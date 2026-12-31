import fs from "node:fs/promises";
import { createReadStream } from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";
import {
  createRepository,
  runWithTenantContext
} from "./database.js";
import { createLearningTools } from "./tools/index.js";
import {
  createDiagnosisAgent,
  createGatewayFromEnvironment,
  createTutoringAgent,
  diagnosisOutputSchema
} from "./llm/index.js";
import { validateAndNormalize } from "./tools/schema.js";
import { loadEnvFile } from "./environment.js";
import {
  AttachmentStore,
  MAX_ATTACHMENT_BYTES
} from "./attachments.js";
import { scheduleAttachmentCleanup } from "./attachment-cleanup.js";
import { extractAttachmentText } from "./attachment-service.js";
import {
  clearAttachmentCrop,
  readAttachmentContent,
  saveAttachmentCrop
} from "./attachment-crop.js";
import {
  EinkPageService,
  etagMatches
} from "./eink/service.js";
import {
  parseDateKey,
  parseMonthKey,
  shanghaiDateKey,
  shanghaiMonthKey
} from "./feedback-calendar.js";
import { selectDailyQuote } from "./eink/dashboard.js";
import { buildHomeSummary } from "./home-summary.js";
import { buildOpenApiDocument } from "./openapi.js";
import {
  resolvePlatformAdminContext,
  resolveRequestTenantContext
} from "./security/tenant-context.js";
import { createAuthService } from "./security/auth-service.js";
import { createDeviceService } from "./security/device-service.js";
import {
  renderPairingQrFrame,
  renderPairingQrSvg
} from "./security/device-pairing-qr.js";
import {
  createInternalOcrTextExtractorFromEnvironment,
  createQuestionScannerFromEnvironment,
  QuestionScanError
} from "./question-bank/scanner.js";
import {
  confirmQuestionScanBoxes,
  enqueueQuestionAnalysis,
  enqueueQuestionScan,
  importQuestionScan
} from "./question-bank/scan-service.js";
import { QuestionScanWorker } from "./question-bank/scan-worker.js";
import { normalizeQuestionTag } from "./question-bank/tags.js";
import {
  CALCULATION_LAYOUTS,
  assertQuestionScanSupported,
  parseCalculationLayout,
  parseQuestionSubject,
  parseQuestionType
} from "./question-bank/subject-policy.js";
import { createVocabStore } from "./vocab/store.js";
import { VocabAudioCatalog } from "./vocab/audio.js";
import {
  createVocabAudioGenerationRuntime,
  createVocabAudioGenerationService
} from "./vocab/audio-generation.js";
import { parseVocabTable } from "./vocab/table-import.js";
import {
  parseDateKey as parseVocabDateKey,
  toDateKey
} from "./vocab/schedule.js";
import { createLearningService } from "./learning/service.js";
import { createDailyLearningDetailService } from "./learning/daily-detail.js";
import { createLegacyReportHistoryService } from "./learning/legacy-reports.js";
import { createLearningHttpHandlers } from "./learning/http.js";
import { createLearningPageService } from "./learning/pages.js";
import { createCompanionMemoryService } from "./companion/memory-service.js";
import { createCompanionHttpHandlers } from "./companion/http.js";
import { createFeatureFlagService } from "./platform/feature-flags.js";

const currentDir = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(currentDir, "..");
loadEnvFile(path.join(projectRoot, ".env"));
const publicDir = path.join(projectRoot, "public");
const port = Number(process.env.PORT || 3000);
const serverStartedAt = new Date().toISOString();
const host = process.env.HOST || "127.0.0.1";
const databasePath =
  process.env.DB_PATH || path.join(projectRoot, "data", "learning.sqlite");
const vocabAudioDirectory = path.resolve(
  process.env.VOCAB_AUDIO_DIR ||
    path.join(path.dirname(databasePath), "vocab-audio")
);
const vocabAudioPrivateDirectory = path.resolve(
  process.env.VOCAB_AUDIO_PRIVATE_DIR ||
    path.join(path.dirname(databasePath), "vocab-audio-private")
);
const attachmentsDirectory = process.env.ATTACHMENTS_DIR
  ? path.resolve(process.env.ATTACHMENTS_DIR)
  : undefined;
const repository = createRepository(databasePath, {
  attachmentDirectory: attachmentsDirectory
});
const featureFlagService = createFeatureFlagService({ repository });
const authService = createAuthService({ repository, featureFlagService });
const deviceService = createDeviceService({
  repository,
  webBaseUrl:
    process.env.PUBLIC_WEB_URL ||
    process.env.XIAOAN_WEB_URL ||
    "http://192.168.1.66"
});
if (
  process.env.PLATFORM_ADMIN_LOGIN &&
  process.env.PLATFORM_ADMIN_PASSWORD
) {
  await authService.ensurePlatformAdmin({
    loginName: process.env.PLATFORM_ADMIN_LOGIN,
    password: process.env.PLATFORM_ADMIN_PASSWORD,
    role: "admin"
  });
}
const vocabStore = createVocabStore(repository.db);
const vocabAudioCatalog = new VocabAudioCatalog({
  rootDir: vocabAudioDirectory
});
const vocabAudioGenerationRuntime =
  await createVocabAudioGenerationRuntime(process.env);
const vocabAudioGeneration = createVocabAudioGenerationService({
  db: repository.db,
  catalog: vocabAudioCatalog,
  privateDir: vocabAudioPrivateDirectory,
  provider: vocabAudioGenerationRuntime.provider,
  transcoder: vocabAudioGenerationRuntime.transcoder
});
vocabAudioGeneration.markInterruptedJobsFailed();
const learningTools = createLearningTools(repository);
const llmGateway = createGatewayFromEnvironment(process.env);
const attachmentStore = new AttachmentStore({
  directory: repository.attachmentDirectory
});
const einkPageService = new EinkPageService({
  repository,
  attachmentStore,
  vocabStore
});
const learningService = createLearningService({ repository });
const dailyLearningDetailService = createDailyLearningDetailService({
  repository,
  cursorSecret:
    process.env.LEARNING_CURSOR_SECRET ||
    process.env.LEARNING_AGENT_SERVICE_TOKEN ||
    ""
});
const legacyReportHistoryService = createLegacyReportHistoryService({
  repository
});
const learningPageService = createLearningPageService({ repository });
const learningHttpHandlers = createLearningHttpHandlers({
  service: learningService,
  dailyDetailService: dailyLearningDetailService,
  legacyReportService: legacyReportHistoryService,
  pageService: learningPageService,
  vocabAudioCatalog,
  vocabAudioGeneration,
  serveAudioAsset,
  agentServiceToken: process.env.LEARNING_AGENT_SERVICE_TOKEN || ""
});
const companionMemoryService = createCompanionMemoryService({ repository });
const companionHttpHandlers = createCompanionHttpHandlers({
  memoryService: companionMemoryService,
  agentServiceToken: process.env.LEARNING_AGENT_SERVICE_TOKEN || ""
});
const internalOcrTextExtractor =
  createInternalOcrTextExtractorFromEnvironment(process.env);
const questionScanner = createQuestionScannerFromEnvironment(process.env, {
  gateway: llmGateway
});
const questionScanWorker = new QuestionScanWorker({
  repository,
  attachmentStore,
  scanner: questionScanner
});
const diagnosisAgent = createDiagnosisAgent({
  repository,
  tools: learningTools,
  gateway: llmGateway
});
const tutoringAgent = createTutoringAgent({
  repository,
  tools: learningTools,
  gateway: llmGateway
});

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".mp3": "audio/mpeg",
  ".ogg": "audio/ogg; codecs=opus"
};
const EDIT_SESSION_TTL_MS = 2 * 60 * 1000;
const REVIEW_SESSION_TTL_MS = 30 * 60 * 1000;
const editSessions = new Map();
const reviewSessions = new Map();

const API_DOCS_HEADERS = {
  "Content-Security-Policy":
    "default-src 'self'; img-src 'self' data: blob:; style-src 'self'; " +
    "script-src 'self'; connect-src 'self'; base-uri 'none'; " +
    "form-action 'none'; frame-ancestors 'none'",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "X-Frame-Options": "DENY",
  "Cache-Control": "no-cache"
};

const API_DOC_REDIRECTS = new Map([
  ["/api", "/api/docs"],
  ["/api-docs", "/api/docs"],
  ["/api-docs/", "/api/docs"],
  ["/docs", "/api/docs"],
  ["/docs/", "/api/docs"],
  ["/openapi.json", "/api/openapi.json"],
  ["/openapi.json/", "/api/openapi.json"]
]);

class HttpError extends Error {
  constructor(status, message, { code = null } = {}) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function sendJson(
  response,
  status,
  value,
  { cacheControl = "no-store" } = {}
) {
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": cacheControl,
    "X-Content-Type-Options": "nosniff"
  });
  response.end(JSON.stringify(value));
}

function firstHeaderValue(value) {
  const raw = Array.isArray(value) ? value[0] : value;
  return String(raw || "").split(",")[0].trim();
}

function requestBaseUrl(request) {
  const forwardedProto = firstHeaderValue(
    request.headers["x-forwarded-proto"]
  );
  const forwardedHost = firstHeaderValue(
    request.headers["x-forwarded-host"]
  );
  const host = forwardedHost || firstHeaderValue(request.headers.host);
  const protocol = forwardedProto === "https" ? "https" : "http";
  if (!host || !/^[A-Za-z0-9._:[\]-]+$/.test(host)) return "/";
  return `${protocol}://${host}`;
}

function canonicalApiPathname(pathname) {
  if (!pathname.startsWith("/api/")) return pathname;
  return pathname.replace(/\/+$/, "");
}

function sendRedirect(response, location) {
  response.writeHead(308, {
    Location: location,
    "Content-Type": "text/plain; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff"
  });
  response.end(`Redirecting to ${location}\n`);
}

async function readJson(request, maxBytes = 1_000_000) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > maxBytes) {
      throw new HttpError(413, "请求内容过大");
    }
    chunks.push(chunk);
  }
  if (!chunks.length) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new HttpError(400, "请求内容不是有效的 JSON");
  }
}

async function readBinary(request, maxBytes = MAX_ATTACHMENT_BYTES) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > maxBytes) {
      throw new HttpError(413, "图片不能超过 8 MB");
    }
    chunks.push(chunk);
  }
  if (!size) throw new HttpError(400, "请选择一张图片");
  return Buffer.concat(chunks);
}

function parseAttachmentIds(value) {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) {
    throw new HttpError(400, "图片附件列表格式无效");
  }
  return value.map((id) => parseId(id));
}

function requireText(value, field, maxLength = 3000) {
  const text = String(value || "").trim();
  if (!text) {
    throw new HttpError(400, `请填写${field}`);
  }
  if (text.length > maxLength) {
    throw new HttpError(400, `${field}内容过长`);
  }
  return text;
}

function optionalText(value, maxLength = 3000) {
  const text = String(value || "").trim();
  if (text.length > maxLength) {
    throw new HttpError(400, "输入内容过长");
  }
  return text;
}

function parseCalendarDate(value, fallback = new Date()) {
  const text = String(value || "").trim();
  if (!text) {
    return new Date(
      fallback.getFullYear(),
      fallback.getMonth(),
      fallback.getDate()
    );
  }
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  if (!match) {
    throw new HttpError(400, "日期格式应为 YYYY-MM-DD");
  }
  const date = new Date(
    Number(match[1]),
    Number(match[2]) - 1,
    Number(match[3])
  );
  if (
    date.getFullYear() !== Number(match[1]) ||
    date.getMonth() !== Number(match[2]) - 1 ||
    date.getDate() !== Number(match[3])
  ) {
    throw new HttpError(400, "日期无效");
  }
  return date;
}

function dayBounds(date) {
  const start = new Date(
    date.getFullYear(),
    date.getMonth(),
    date.getDate(),
    0,
    0,
    0,
    0
  );
  const end = new Date(
    date.getFullYear(),
    date.getMonth(),
    date.getDate(),
    23,
    59,
    59,
    999
  );
  return { from: start.toISOString(), to: end.toISOString() };
}

function optionalKnowledgePoint(value) {
  const name = optionalText(value, 100);
  if (name && !repository.getKnowledgePoint(name)) {
    throw new HttpError(400, "指定知识点不在当前知识目录中");
  }
  return name || null;
}

function parseId(value) {
  const id = Number(value);
  if (!Number.isInteger(id) || id <= 0) {
    throw new HttpError(400, "题目编号无效");
  }
  return id;
}

function requireQuestionScanAccess(scanId) {
  const scan = repository.getQuestionScan(scanId);
  if (!scan) throw new HttpError(404, "没有找到这次扫描任务");
  return scan;
}

function parseQuestionTagLimit(value) {
  if (value === null) return 20;
  const text = String(value);
  if (!/^\d+$/.test(text)) {
    throw new HttpError(400, "limit 必须是 1～50 的整数");
  }
  const limit = Number(text);
  if (!Number.isInteger(limit) || limit < 1 || limit > 50) {
    throw new HttpError(400, "limit 必须是 1～50 的整数");
  }
  return limit;
}

function parseEinkId(value) {
  const text = String(value ?? "").trim();
  if (!/^\d+$/.test(text)) {
    throw new HttpError(400, "题目编号必须是正整数");
  }
  const id = Number(text);
  if (!Number.isSafeInteger(id) || id <= 0) {
    throw new HttpError(400, "题目编号必须是正整数");
  }
  return id;
}

function parseEinkLimit(value) {
  if (value === null) return 20;
  const text = String(value);
  if (!/^\d+$/.test(text)) {
    throw new HttpError(400, "limit 必须是 1～20 的整数");
  }
  const limit = Number(text);
  if (!Number.isInteger(limit) || limit < 1 || limit > 20) {
    throw new HttpError(400, "limit 必须是 1～20 的整数");
  }
  return limit;
}

function parseEinkMode(value) {
  if (value === null) return "question";
  if (value === "question" || value === "answer") return value;
  throw new HttpError(400, "mode 只能是 question 或 answer");
}

function parseEinkMathLimit(value) {
  if (value === null) return 20;
  const text = String(value).trim();
  if (!/^\d+$/.test(text)) {
    throw new HttpError(400, "mathLimit 必须是 1～20 的整数");
  }
  const limit = Number(text);
  if (!Number.isInteger(limit) || limit < 1 || limit > 20) {
    throw new HttpError(400, "mathLimit 必须是 1～20 的整数");
  }
  return limit;
}

function parseEinkVocabIndex(value) {
  if (value === null) return 1;
  const text = String(value).trim();
  const index = Number(text);
  if (!/^[1-9]\d*$/.test(text) || !Number.isSafeInteger(index)) {
    throw new HttpError(400, "index 必须是从 1 开始的整数");
  }
  return index;
}

function parseEinkVocabMode(subject, value) {
  if (value === null) return null;
  if (subject === "chinese") {
    throw new HttpError(400, "语文听写不支持 mode 参数");
  }
  const mode = String(value).trim();
  if (!VOCAB_ENGLISH_MODES.has(mode)) {
    throw new HttpError(400, "mode 只能是 zh_to_en 或 en_to_zh");
  }
  return mode;
}

function parseEinkVocabView(value) {
  if (value === null) return "question";
  const view = String(value).trim();
  if (view !== "question" && view !== "answer") {
    throw new HttpError(400, "view 只能是 question 或 answer");
  }
  return view;
}

const VOCAB_SUBJECTS = new Set(["chinese", "english"]);
const VOCAB_ITEM_STATUSES = new Set(["active", "mastered", "unknown"]);
const VOCAB_ENGLISH_MODES = new Set(["zh_to_en", "en_to_zh"]);
const VOCAB_LIST_TYPES = {
  chinese: new Set(["会认", "会写", "词语"]),
  english: new Set(["单词", "短语"])
};

function currentVocabStudentId() {
  const student = repository.getStudent();
  if (!student) throw new HttpError(400, "缺少默认学生，无法使用字词模块");
  return student.id;
}

function requireParentSessionContext(request) {
  const context = request.tenantContext;
  if (!context || context.source !== "parent_session") {
    throw new HttpError(403, "只有家长会话可以管理词书音频", {
      code: "PARENT_SESSION_REQUIRED"
    });
  }
  return context;
}

function requireFamilyStudent(studentId) {
  const student = repository.getStudent(parseId(studentId));
  if (!student) {
    throw new HttpError(404, "家庭中没有这个孩子", {
      code: "STUDENT_NOT_FOUND"
    });
  }
  return student;
}

function buildSubjectBooks(student) {
  const mathTextbooks = repository
    .getTextbooks({ selectable: true })
    .filter((textbook) => textbook.subject === "math");
  const chinese = vocabStore.listTextbooks({
    studentId: student.id,
    subject: "chinese"
  });
  const english = vocabStore.listTextbooks({
    studentId: student.id,
    subject: "english"
  });
  return {
    student,
    subjects: {
      math: {
        subject: "math",
        currentTextbookId: student.textbookId ?? null,
        currentTextbook: student.textbook,
        textbooks: mathTextbooks
      },
      chinese: {
        subject: "chinese",
        currentTextbookId: chinese.currentTextbookId,
        isDefault: chinese.isDefault,
        textbooks: chinese.textbooks.filter(
          (textbook) => textbook.kind === "textbook"
        )
      },
      english: {
        subject: "english",
        currentTextbookId: english.currentTextbookId,
        isDefault: english.isDefault,
        textbooks: english.textbooks
      }
    }
  };
}

function parseVocabSubject(value) {
  const subject = String(value ?? "").trim();
  if (!VOCAB_SUBJECTS.has(subject)) {
    throw new HttpError(400, "subject 只能是 chinese 或 english");
  }
  return subject;
}

function parseVocabStatus(value) {
  const status = String(value ?? "").trim();
  if (!VOCAB_ITEM_STATUSES.has(status)) {
    throw new HttpError(400, "status 只能是 active、mastered 或 unknown");
  }
  return status;
}

function parseVocabEnglishMode(value) {
  const mode = String(value ?? "").trim();
  if (!VOCAB_ENGLISH_MODES.has(mode)) {
    throw new HttpError(400, "english_mode 只能是 zh_to_en 或 en_to_zh");
  }
  return mode;
}

function parseVocabListType(subject, value) {
  const listType =
    String(value ?? "").trim() || (subject === "chinese" ? "会写" : "单词");
  if (!VOCAB_LIST_TYPES[subject].has(listType)) {
    throw new HttpError(
      400,
      subject === "chinese"
        ? "list_type 只能是 会认、会写 或 词语"
        : "list_type 只能是 单词 或 短语"
    );
  }
  return listType;
}

function parseVocabItemId(value, field = "条目编号") {
  const id = Number(value);
  if (!Number.isInteger(id) || id <= 0) {
    throw new HttpError(400, `${field}无效`);
  }
  return id;
}

function parseVocabOptionalId(value) {
  if (value === undefined || value === null || value === "") return null;
  return parseVocabItemId(value, "编号");
}

function parseVocabDueAt(value) {
  const dueAt = parseVocabDateKey(value);
  if (!dueAt) throw new HttpError(400, "到期日期格式应为 YYYY-MM-DD");
  return dueAt;
}

function parseVocabDailyLimit(value) {
  const limit = Number(value);
  if (!Number.isInteger(limit) || limit < 5 || limit > 100) {
    throw new HttpError(400, "每日复习上限必须是 5～100 的整数");
  }
  return limit;
}

function parseVocabEnglishAutoWaitSeconds(value) {
  const seconds = Number(value);
  if (!Number.isInteger(seconds) || seconds < 3 || seconds > 60) {
    throw new HttpError(400, "英语自动听写等待时间必须是 3～60 的整数秒");
  }
  return seconds;
}

function parseVocabChineseAutoWaitSeconds(value) {
  const seconds = Number(value);
  if (!Number.isInteger(seconds) || seconds < 3 || seconds > 60) {
    throw new HttpError(400, "语文自动听写等待时间必须是 3～60 的整数秒");
  }
  return seconds;
}

function parseVocabTrainingDuration(value) {
  const days = Number(value);
  if (!Number.isInteger(days) || days < 1 || days > 3650) {
    throw new HttpError(400, "背诵天数必须是 1～3650 的整数");
  }
  return days;
}

function parseVocabTrainingDailyCount(value) {
  const count = Number(value);
  if (!Number.isInteger(count) || count < 1 || count > 100) {
    throw new HttpError(400, "每日新词数必须是 1～100 的整数");
  }
  return count;
}

function parseVocabPageNumber(value) {
  const page = value === null || value === undefined || value === ""
    ? 1
    : Number(value);
  if (!Number.isInteger(page) || page < 1 || page > 100000) {
    throw new HttpError(400, "页码无效");
  }
  return page;
}

function parseVocabPageSize(value) {
  const size = value === null || value === undefined || value === ""
    ? 20
    : Number(value);
  if (!Number.isInteger(size) || size < 1 || size > 100) {
    throw new HttpError(400, "每页条数必须是 1～100 的整数");
  }
  return size;
}

function parseVocabSearchQuery(value) {
  const query = String(value ?? "").trim();
  if (query.length > 100) {
    throw new HttpError(400, "搜索词过长");
  }
  return query;
}

function parseVocabGrade(value) {
  const grade = Number(value);
  if (!Number.isInteger(grade) || grade < 1 || grade > 12) {
    throw new HttpError(400, "年级必须是 1～12 的整数");
  }
  return grade;
}

function parseVocabOptionalGrade(value) {
  if (value === undefined || value === null || value === "") return null;
  return parseVocabGrade(value);
}

function parseVocabSemester(value) {
  const semester = String(value ?? "").trim();
  if (!["full", "upper", "lower"].includes(semester)) {
    throw new HttpError(400, "学期只能是 full、upper 或 lower");
  }
  return semester;
}

function parseVocabOptionalSemester(value) {
  if (value === undefined || value === null || value === "") return null;
  return parseVocabSemester(value);
}

function parseVocabPastedText(subject, text) {
  const entries = [];
  for (const rawLine of String(text).split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const tokens = line.split(/\s+/);
    if (subject === "chinese") {
      entries.push({
        term: tokens[0],
        pinyin: tokens[1] || "",
        meaning: tokens.slice(2).join(" ")
      });
    } else {
      entries.push({
        term: tokens[0],
        meaning: tokens.slice(1).join(" ")
      });
    }
  }
  if (!entries.length) throw new HttpError(400, "没有可导入的词条");
  return entries;
}

function parseVocabEntry(subject, raw) {
  if (!raw || typeof raw !== "object") {
    throw new HttpError(400, "词条格式无效");
  }
  const term = requireText(raw.term ?? raw.word, "词条", 50);
  const kind =
    subject === "chinese"
      ? raw.kind === "char" || raw.kind === "word"
        ? raw.kind
        : [...term].length === 1
          ? "char"
          : "word"
      : null;
  return {
    term,
    kind,
    pinyin: optionalText(raw.pinyin, 100),
    meaning: optionalText(raw.meaning, 200),
    phonetic: optionalText(raw.phonetic, 100),
    pos: optionalText(raw.pos, 20),
    exampleEn: optionalText(raw.exampleEn, 500),
    exampleZh: optionalText(raw.exampleZh, 500),
    pinyinInBook: optionalText(raw.pinyinInBook, 100),
    dictationWord:
      subject === "chinese" &&
      (raw.dictationWord !== undefined || raw.dictation_word !== undefined)
        ? optionalText(raw.dictationWord ?? raw.dictation_word, 20)
        : undefined,
    dictationPinyin:
      subject === "chinese" &&
      (raw.dictationPinyin !== undefined || raw.dictation_pinyin !== undefined)
        ? optionalText(raw.dictationPinyin ?? raw.dictation_pinyin, 100)
        : undefined,
    unitId: parseVocabOptionalId(raw.unitId),
    lessonId: parseVocabOptionalId(raw.lessonId),
    listType:
      raw.listType === undefined || raw.listType === null
        ? null
        : parseVocabListType(subject, raw.listType),
    position: Number.isInteger(raw.position) ? raw.position : null,
    dueAt:
      raw.dueAt === undefined || raw.dueAt === null
        ? null
        : parseVocabDueAt(raw.dueAt)
  };
}

function issueEditSession(mistakeId, context) {
  const token = randomUUID();
  editSessions.set(token, {
    mistakeId,
    context,
    expiresAt: Date.now() + EDIT_SESSION_TTL_MS
  });
  return {
    token,
    expiresAt: new Date(
      Date.now() + EDIT_SESSION_TTL_MS
    ).toISOString()
  };
}

function consumeEditSession(token, mistakeId) {
  const session = editSessions.get(token);
  editSessions.delete(token);
  if (
    !session ||
    session.expiresAt <= Date.now() ||
    session.mistakeId !== mistakeId
  ) {
    return null;
  }
  return session;
}

function issueReviewSession(mistakeId) {
  const id = randomUUID();
  reviewSessions.set(id, {
    mistakeId,
    answered: false,
    expiresAt: Date.now() + REVIEW_SESSION_TTL_MS
  });
  return id;
}

function getReviewSession(id, mistakeId) {
  const session = reviewSessions.get(id);
  if (
    !session ||
    session.expiresAt <= Date.now() ||
    session.mistakeId !== mistakeId
  ) {
    if (session) reviewSessions.delete(id);
    return null;
  }
  return session;
}

function markReviewSessionAnswered(id, mistakeId) {
  const session = getReviewSession(id, mistakeId);
  if (!session) return false;
  session.answered = true;
  return true;
}

const ANSWER_TYPES = new Set([
  "auto",
  "text",
  "number",
  "fraction",
  "percent",
  "ratio"
]);
const COMPARISON_RULES = new Set([
  "auto",
  "exact",
  "numeric",
  "ratio",
  "text"
]);
const SCAN_ANSWER_TYPES = new Set([
  "auto",
  "text",
  "number",
  "fraction",
  "percent",
  "ratio"
]);

function parseMistakeParts(
  value,
  { required = false, requireAnswers = true } = {}
) {
  if (value === undefined) {
    if (required) {
      throw new HttpError(400, "请至少添加一个小问");
    }
    return undefined;
  }
  if (Array.isArray(value) && value.length === 0 && !required) {
    return undefined;
  }
  if (!Array.isArray(value) || !value.length || value.length > 20) {
    throw new HttpError(400, "小问数量必须在 1～20 之间");
  }
  return value.map((part, index) => {
    if (!part || typeof part !== "object") {
      throw new HttpError(400, `第 ${index + 1} 个小问格式无效`);
    }
    const acceptedAnswers = Array.isArray(part.acceptedAnswers)
      ? part.acceptedAnswers
          .map((answer) => optionalText(answer, 1000))
          .filter(Boolean)
      : [];
    if (requireAnswers && !acceptedAnswers.length) {
      throw new HttpError(400, `第 ${index + 1} 个小问缺少答案`);
    }
    const answerType = String(part.answerType || "auto");
    const comparisonRule = String(part.comparisonRule || "auto");
    if (!ANSWER_TYPES.has(answerType)) {
      throw new HttpError(400, `第 ${index + 1} 个小问答案类型无效`);
    }
    if (!COMPARISON_RULES.has(comparisonRule)) {
      throw new HttpError(400, `第 ${index + 1} 个小问比较规则无效`);
    }
    const calculationLayout =
      part.calculationLayout === undefined || part.calculationLayout === null
        ? null
        : String(part.calculationLayout).trim();
    if (
      calculationLayout &&
      !CALCULATION_LAYOUTS.includes(calculationLayout)
    ) {
      throw new HttpError(400, `第 ${index + 1} 个小问计算形式无效`);
    }
    return {
      label: optionalText(part.label, 200),
      prompt: optionalText(part.prompt, 2000),
      studentAnswer: optionalText(part.studentAnswer, 1000),
      answerType,
      comparisonRule,
      knowledgePoint: optionalText(part.knowledgePoint, 100),
      hint: optionalText(part.hint, 2000),
      explanation: optionalText(part.explanation, 3000),
      calculationLayout,
      acceptedAnswers
    };
  });
}

function parseSolutionSteps(value) {
  if (!Array.isArray(value) || value.length > 20) {
    throw new HttpError(400, "解题步骤必须为数组，且最多 20 条");
  }
  return value
    .map((step) => optionalText(step, 2000))
    .filter(Boolean);
}

function parseAttemptAnswers(value) {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || !value.length || value.length > 20) {
    throw new HttpError(400, "作答小问数量必须在 1～20 之间");
  }
  return value.map((item) => {
    const partId = parseId(item?.partId);
    return {
      partId,
      value: optionalText(item?.value, 3000)
    };
  });
}

function parseConfirmedDiagnosis(value) {
  if (value === undefined || value === null) return null;
  if (typeof value !== "object" || Array.isArray(value)) {
    throw new HttpError(400, "诊断信息格式无效");
  }
  const normalized = validateAndNormalize(
    {
      knowledgePoint: value.knowledgePoint,
      errorType: value.errorType,
      errorStep: value.errorStep,
      missingConcept: value.missingConcept,
      initialHint: value.initialHint || value.hint,
      confidence: value.confidence,
      evidence: value.evidence,
      knowledgeSources: value.knowledgeSources,
      ...(value.partAnalyses
        ? { partAnalyses: value.partAnalyses }
        : {})
    },
    diagnosisOutputSchema
  );
  return {
    ...normalized,
    source: String(value.source || "llm"),
    provider: optionalText(value.provider, 100),
    model: optionalText(value.model, 200),
    promptVersion: optionalText(value.promptVersion, 100),
    agentRunId:
      Number.isInteger(value.agentRunId) && value.agentRunId > 0
        ? value.agentRunId
        : null,
    contextHash: optionalText(value.contextHash, 128),
    rawOutput: value.rawOutput || normalized
  };
}

function diagnosisContextHash(input) {
  const canonical = input.parts?.length
    ? {
        question: input.question,
        analysis: input.analysis || "",
        parts: input.parts.map((part) => ({
          label: part.label,
          prompt: part.prompt,
          studentAnswer: part.studentAnswer,
          answerType: part.answerType,
          comparisonRule: part.comparisonRule,
          knowledgePoint: part.knowledgePoint,
          calculationLayout: part.calculationLayout,
          acceptedAnswers: part.acceptedAnswers
        }))
      }
    : {
        question: input.question,
        studentAnswer: input.studentAnswer || "",
        correctAnswer: input.correctAnswer || "",
        analysis: input.analysis || ""
      };
  return createHash("sha256")
    .update(JSON.stringify(canonical))
    .digest("hex");
}

async function handleMistakeUpdate(request, response, mistakeId) {
  const body = await readJson(request);
  const input = {};
  if (Object.hasOwn(body, "question")) {
    input.question = optionalText(body.question, 3000);
  }
  if (Object.hasOwn(body, "studentAnswer")) {
    input.studentAnswer = optionalText(body.studentAnswer, 1000);
  }
  const parts = parseMistakeParts(body.parts);
  if (parts) input.parts = parts;
  if (Object.hasOwn(body, "correctAnswer") && !parts) {
    input.correctAnswer = requireText(body.correctAnswer, "正确答案", 1000);
  }
  if (Object.hasOwn(body, "analysis")) {
    input.analysis = optionalText(body.analysis);
  }
  if (Object.hasOwn(body, "solutionSteps")) {
    input.solutionSteps = parseSolutionSteps(body.solutionSteps);
  }
  if (Object.hasOwn(body, "knowledgePoint")) {
    input.knowledgePoint = requireText(body.knowledgePoint, "知识点", 100);
  }
  if (Object.hasOwn(body, "errorType")) {
    input.errorType = requireText(body.errorType, "错因", 100);
  }
  if (Object.hasOwn(body, "subject")) {
    input.subject = parseQuestionSubject(body.subject);
  }
  if (Object.hasOwn(body, "questionType")) {
    input.questionType = String(body.questionType || "general");
  }
  if (Object.hasOwn(body, "calculationLayout")) {
    input.calculationLayout =
      body.calculationLayout === null
        ? null
        : String(body.calculationLayout);
  }
  if (Object.hasOwn(body, "attachmentIds")) {
    input.attachmentIds = parseAttachmentIds(body.attachmentIds);
  }

  const result = await learningTools.invoke(
    "update_mistake",
    {
      mistakeId,
      ...input
    },
    {
      caller: "ui",
      idempotencyKey: request.headers["idempotency-key"]
    }
  );
  const mistake = repository.getMistake(result.mistakeId, {
    includeSolution: true
  });
  return sendJson(response, 200, {
    ...result,
    mistake
  });
}

let buildInfoPromise;
function normalizeVersionLabel(value) {
  const text = String(value || "").trim();
  if (!text) return "dev";
  return /^v/i.test(text) ? text : `v${text}`;
}

async function getBuildInfo() {
  if (!buildInfoPromise) {
    buildInfoPromise = Promise.all([
      fs.readFile(path.join(currentDir, "server.js")),
      fs.readFile(path.join(publicDir, "app.js")),
      fs.readFile(path.join(publicDir, "index.html")),
      fs.readFile(path.join(publicDir, "styles.css")),
      fs.readFile(path.join(projectRoot, "package.json"))
    ])
      .then(
        ([
          serverSource,
          appSource,
          indexSource,
          stylesSource,
          packageSource
        ]) => {
          let packageVersion = "";
          try {
            packageVersion = JSON.parse(packageSource.toString("utf8")).version;
          } catch {
            packageVersion = "";
          }
          const version = String(
            process.env.APP_VERSION || packageVersion || "dev"
          ).trim();
          return {
            server: createHash("sha256")
              .update(serverSource)
              .digest("hex")
              .slice(0, 12),
            appJs: createHash("sha256")
              .update(appSource)
              .digest("hex")
              .slice(0, 12),
            indexHtml: createHash("sha256")
              .update(indexSource)
              .digest("hex")
              .slice(0, 12),
            stylesCss: createHash("sha256")
              .update(stylesSource)
              .digest("hex")
              .slice(0, 12),
            version: version || "dev",
            versionLabel: normalizeVersionLabel(version)
          };
        }
      )
      .catch(() => null);
  }
  return buildInfoPromise;
}

async function handleApi(request, response, url) {
  const canonicalPathname = canonicalApiPathname(url.pathname);
  if (canonicalPathname !== url.pathname) url.pathname = canonicalPathname;

  request.tenantContext = resolveRequestTenantContext({
    repository,
    headers: request.headers,
    allowDefaultFamily: false
  });

  return runWithTenantContext(request.tenantContext, () =>
    handleTenantApi(request, response, url)
  );
}

async function handleTenantApi(request, response, url) {

  if (
    (request.method === "GET" || request.method === "HEAD") &&
    API_DOC_REDIRECTS.has(url.pathname)
  ) {
    return sendRedirect(response, API_DOC_REDIRECTS.get(url.pathname));
  }

  if (request.method === "GET" && url.pathname === "/api/openapi.json") {
    return sendJson(
      response,
      200,
      buildOpenApiDocument({ baseUrl: requestBaseUrl(request) })
    );
  }

  if (
    request.method === "GET" &&
    (url.pathname === "/api/docs" || url.pathname === "/api/docs/")
  ) {
    return serveStatic(
      request,
      response,
      "/api-docs.html",
      API_DOCS_HEADERS
    );
  }

  const privateParentLearningPath =
    /^\/api\/parent\/(?:children\/[^/]+\/daily-learning|learning-records)(?:\/|$)/.test(
      url.pathname
    );
  const privateLearningRecordPath =
    /^\/api\/learning\/v2\/record-sessions(?:\/|$)/.test(url.pathname);
  const privateLegacyReportPath =
    /^\/api\/learning\/v2\/reports\/history(?:\/|$)/.test(url.pathname);
  if (
    !request.tenantContext &&
    (privateParentLearningPath ||
      privateLearningRecordPath ||
      privateLegacyReportPath) &&
    String(request.headers["x-platform-session"] || "").trim()
  ) {
    resolvePlatformAdminContext({
      repository,
      headers: request.headers
    });
    const isDailyDetail =
      /^\/api\/parent\/children\/[^/]+\/daily-learning(?:\/|$)/.test(
        url.pathname
      );
    throw new HttpError(
      403,
      isDailyDetail
        ? "平台管理员不能绕过家庭授权查看学习明细"
        : privateLegacyReportPath
          ? "平台管理员不能绕过家庭授权查看历史报告"
          : "平台管理员不能绕过家庭授权查看学习记录",
      {
        code: isDailyDetail
          ? "LEARNING_DAILY_DETAIL_FORBIDDEN"
          : privateLegacyReportPath
            ? "LEGACY_REPORT_FORBIDDEN"
            : "LEARNING_RECORD_FORBIDDEN"
      }
    );
  }

  if (await learningHttpHandlers.handleBrowser(request, response, url)) {
    return;
  }
  if (await companionHttpHandlers.handleBrowser(request, response, url)) {
    return;
  }

  if (request.method === "GET" && url.pathname === "/api/health") {
    const build = await getBuildInfo();
    return sendJson(response, 200, {
      ok: true,
      appVersion: build?.version || process.env.APP_VERSION || null,
      startedAt: serverStartedAt,
      schemaVersion: repository.getSchemaVersion(),
      toolCount: learningTools.listTools("ui").length,
      build,
      capabilities: {
        mistakeUpdate: {
          postUpdate: "/api/mistakes/:id/update",
          patch: "/api/mistakes/:id"
        },
        feedbackCalendar: true
      }
    });
  }

  if (request.method === "POST" && url.pathname === "/api/auth/setup") {
    const body = await readJson(request);
    return sendJson(
      response,
      200,
      await authService.setupDefaultOwner({
        loginName: body.loginName,
        password: body.password
      })
    );
  }

  if (request.method === "POST" && url.pathname === "/api/auth/register") {
    const body = await readJson(request);
    return sendJson(
      response,
      201,
      await authService.registerFamily({
        inviteCode: body.inviteCode,
        familyName: body.familyName,
        loginName: body.loginName,
        password: body.password,
        childName: body.childName,
        childGrade: body.childGrade
      })
    );
  }

  if (request.method === "POST" && url.pathname === "/api/auth/login") {
    const body = await readJson(request);
    return sendJson(
      response,
      200,
      await authService.loginFamily({
        loginName: body.loginName,
        password: body.password
      })
    );
  }

  if (request.method === "POST" && url.pathname === "/api/auth/logout") {
    const token = request.headers["x-family-session"];
    return sendJson(response, 200, {
      revoked: authService.logoutFamily(token)
    });
  }

  if (request.method === "POST" && url.pathname === "/api/devices/pair") {
    const body = await readJson(request);
    return sendJson(
      response,
      201,
      deviceService.pairDevice({
        code: body.code,
        name: body.name,
        kind: body.kind
      })
    );
  }

  if (
    request.method === "POST" &&
    url.pathname === "/api/devices/pairing-claims"
  ) {
    const body = await readJson(request);
    return sendJson(
      response,
      201,
      deviceService.createPairingClaim({
        name: body.name,
        kind: body.kind,
        ttlMs:
          body.ttlMinutes === undefined
            ? undefined
            : Number(body.ttlMinutes) * 60 * 1000
      })
    );
  }

  const pairingClaimQrMatch = url.pathname.match(
    /^\/api\/devices\/pairing-claims\/(claim_[A-Za-z0-9_-]+)$/
  );
  if (
    pairingClaimQrMatch &&
    request.method === "GET" &&
    url.searchParams.get("format") === "svg"
  ) {
    const payload = deviceService.pairingClaimQrPayload(
      pairingClaimQrMatch[1]
    );
    const body = Buffer.from(renderPairingQrSvg(payload), "utf8");
    response.writeHead(200, {
      "Content-Type": "image/svg+xml; charset=utf-8",
      "Content-Length": body.length,
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff"
    });
    response.end(body);
    return;
  }

  const pairingClaimPageMatch = url.pathname.match(
    /^\/api\/devices\/pairing-claims\/(claim_[A-Za-z0-9_-]+)\/page$/
  );
  if (pairingClaimPageMatch && request.method === "GET") {
    const authorized = deviceService.authorizePairingClaimPage({
      claimId: pairingClaimPageMatch[1],
      pollSecret: request.headers["x-pairing-claim-secret"]
    });
    const body = renderPairingQrFrame(authorized.qrPayload);
    response.writeHead(200, {
      "Content-Type": "application/octet-stream",
      "Content-Length": body.length,
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "X-Layout-Version": "m1-pairing-v1"
    });
    response.end(body);
    return;
  }

  const pairingClaimPollMatch = url.pathname.match(
    /^\/api\/devices\/pairing-claims\/(claim_[A-Za-z0-9_-]+)\/claim$/
  );
  if (pairingClaimPollMatch && request.method === "POST") {
    const body = await readJson(request);
    const result = deviceService.claimPairingClaim({
      claimId: pairingClaimPollMatch[1],
      pollSecret: body.pollSecret
    });
    return sendJson(
      response,
      result.status === "pending" ? 202 : 201,
      result
    );
  }

  if (request.method === "GET" && url.pathname === "/api/devices/me") {
    return sendJson(
      response,
      200,
      deviceService.getDeviceProfile(request.tenantContext)
    );
  }

  if (request.method === "POST" && url.pathname === "/api/devices/heartbeat") {
    return sendJson(
      response,
      200,
      deviceService.heartbeat(request.tenantContext)
    );
  }

  if (
    !url.pathname.startsWith("/api/admin/") &&
    url.pathname !== "/api/operations/metrics" &&
    !request.tenantContext
  ) {
    throw new HttpError(401, "请先登录家长账号", {
      code: "TENANT_CONTEXT_REQUIRED"
    });
  }

  if (
    request.tenantContext?.source === "device_token" &&
    (url.pathname === "/api/family" ||
      url.pathname.startsWith("/api/family/"))
  ) {
    throw new HttpError(403, "设备令牌不能访问家庭管理接口", {
      code: "DEVICE_SCOPE_DENIED"
    });
  }

  if (
    request.tenantContext?.source === "device_token" &&
    request.method !== "GET" &&
    url.pathname !== "/api/devices/heartbeat"
  ) {
    throw new HttpError(403, "设备令牌只允许读取学习数据", {
      code: "DEVICE_READ_ONLY"
    });
  }

  if (
    request.method === "POST" &&
    url.pathname === "/api/family/devices/pairing-codes"
  ) {
    const body = await readJson(request);
    return sendJson(
      response,
      201,
      deviceService.issuePairingCode(request.tenantContext, {
        studentId: parseId(body.studentId),
        ttlMs:
          body.ttlMinutes === undefined
            ? undefined
            : Number(body.ttlMinutes) * 60 * 1000
      })
    );
  }

  const pairingClaimParentMatch = url.pathname.match(
    /^\/api\/devices\/pairing-claims\/(claim_[A-Za-z0-9_-]+)$/
  );
  if (
    pairingClaimParentMatch &&
    request.method === "GET"
  ) {
    return sendJson(
      response,
      200,
      deviceService.inspectPairingClaim(
        request.tenantContext,
        pairingClaimParentMatch[1]
      )
    );
  }
  const pairingClaimApproveParentMatch = url.pathname.match(
    /^\/api\/devices\/pairing-claims\/(claim_[A-Za-z0-9_-]+)\/approve$/
  );
  if (
    pairingClaimApproveParentMatch &&
    request.method === "POST"
  ) {
    const body = await readJson(request);
    return sendJson(
      response,
      200,
      deviceService.approvePairingClaim(
        request.tenantContext,
        pairingClaimApproveParentMatch[1],
        { studentId: parseId(body.studentId) }
      )
    );
  }

  if (request.method === "GET" && url.pathname === "/api/family/devices") {
    return sendJson(
      response,
      200,
      deviceService.listDevices(request.tenantContext)
    );
  }

  const familyDeviceMatch = url.pathname.match(
    /^\/api\/family\/devices\/(\d+)$/
  );
  if (familyDeviceMatch && request.method === "PATCH") {
    const body = await readJson(request);
    return sendJson(
      response,
      200,
      deviceService.rebindDevice(
        request.tenantContext,
        parseId(familyDeviceMatch[1]),
        { studentId: parseId(body.studentId) }
      )
    );
  }

  const familyDeviceRevokeMatch = url.pathname.match(
    /^\/api\/family\/devices\/(\d+)\/revoke$/
  );
  if (familyDeviceRevokeMatch && request.method === "POST") {
    return sendJson(
      response,
      200,
      deviceService.revokeDevice(
        request.tenantContext,
        parseId(familyDeviceRevokeMatch[1])
      )
    );
  }

  if (request.method === "GET" && url.pathname === "/api/family") {
    return sendJson(
      response,
      200,
      authService.getFamilyOverview(request.tenantContext)
    );
  }

  if (request.method === "PATCH" && url.pathname === "/api/family") {
    const body = await readJson(request);
    return sendJson(
      response,
      200,
      authService.updateFamily(request.tenantContext, {
        name: body.name
      })
    );
  }

  if (request.method === "GET" && url.pathname === "/api/family/current-student") {
    const currentStudent = authService.getCurrentStudent(
      request.tenantContext
    );
    return sendJson(response, 200, {
      currentStudent,
      currentStudentId: currentStudent.id,
      students: repository.listFamilyStudentsWithOptions(
        request.tenantContext.familyId
      )
    });
  }

  if (request.method === "PUT" && url.pathname === "/api/family/current-student") {
    const body = await readJson(request);
    const result = authService.switchCurrentStudent(
      request.tenantContext,
      parseId(body.studentId)
    );
    return sendJson(response, 200, {
      previousStudentId: result.before?.id ?? null,
      currentStudentId: result.after.id,
      currentStudent: result.after
    });
  }

  if (request.method === "GET" && url.pathname === "/api/family/students") {
    return sendJson(
      response,
      200,
      authService.getFamilyOverview(request.tenantContext).students
    );
  }

  if (request.method === "POST" && url.pathname === "/api/family/students") {
    const body = await readJson(request);
    return sendJson(
      response,
      201,
      authService.createChild(request.tenantContext, {
        name: body.name,
        grade: body.grade
      })
    );
  }

  const familyStudentMatch = url.pathname.match(
    /^\/api\/family\/students\/(\d+)$/
  );
  if (familyStudentMatch && request.method === "PATCH") {
    const body = await readJson(request);
    return sendJson(
      response,
      200,
      authService.updateChild(request.tenantContext, parseId(familyStudentMatch[1]), {
        name: body.name,
        grade: body.grade,
        status: body.status
      })
    );
  }

  const familyStudentArchiveMatch = url.pathname.match(
    /^\/api\/family\/students\/(\d+)\/archive$/
  );
  if (familyStudentArchiveMatch && request.method === "POST") {
    return sendJson(
      response,
      200,
      authService.archiveChild(
        request.tenantContext,
        parseId(familyStudentArchiveMatch[1])
      )
    );
  }

  const familyStudentBooksMatch = url.pathname.match(
    /^\/api\/family\/students\/(\d+)\/subject-books$/
  );
  if (familyStudentBooksMatch && request.method === "GET") {
    const student = requireFamilyStudent(familyStudentBooksMatch[1]);
    return sendJson(response, 200, buildSubjectBooks(student));
  }
  if (familyStudentBooksMatch && request.method === "PUT") {
    const body = await readJson(request);
    const student = requireFamilyStudent(familyStudentBooksMatch[1]);
    const subject = String(body.subject || "").trim();
    if (subject === "math") {
      const result = authService.assignChildMathTextbook(
        request.tenantContext,
        student.id,
        {
          textbookId: (() => {
            try {
              return parseId(body.textbookId);
            } catch {
              throw new HttpError(400, "请选择数学教材", {
                code: "MATH_TEXTBOOK_REQUIRED"
              });
            }
          })(),
          confirmCrossGrade: body.confirmCrossGrade === true,
          gradeChangeReason: optionalText(body.gradeChangeReason, 200)
        }
      );
      return sendJson(response, 200, {
        ...buildSubjectBooks(result.after),
        gradeChange: result.gradeChange
      });
    }
    if (subject !== "chinese" && subject !== "english") {
      throw new HttpError(400, "subject 只能是 math、chinese 或 english");
    }
    const field = subject === "chinese" ? "chineseTextbookId" : "englishTextbookId";
    if (!Object.hasOwn(body, "textbookId")) {
      throw new HttpError(400, "请提供 textbookId");
    }
    const textbookId =
      body.textbookId === null
        ? null
        : parseVocabItemId(body.textbookId, "教材编号");
    const before = vocabStore.getSettings(student.id).textbooks[subject];
    const settings = vocabStore.updateSettings(student.id, {
      [field]: textbookId
    });
    repository.insertAuditEvent({
      familyId: request.tenantContext.familyId,
      actorType: "parent",
      actorId: request.tenantContext.userId,
      action: "student.vocab_textbook_selected",
      targetType: "student",
      targetId: student.id,
      before: { subject, textbookId: before },
      after: { subject, textbookId }
    });
    void settings;
    return sendJson(response, 200, buildSubjectBooks(student));
  }

  if (request.method === "GET" && url.pathname === "/api/family/audit") {
    return sendJson(
      response,
      200,
      authService.listFamilyAudit(request.tenantContext, {
        limit: Number(url.searchParams.get("limit") || 50)
      })
    );
  }

  if (request.method === "POST" && url.pathname === "/api/admin/login") {
    const body = await readJson(request);
    return sendJson(
      response,
      200,
      await authService.loginPlatformAdmin({
        loginName: body.loginName,
        password: body.password
      })
    );
  }

  if (request.method === "POST" && url.pathname === "/api/admin/logout") {
    const token = request.headers["x-platform-session"];
    return sendJson(response, 200, {
      revoked: authService.logoutPlatformAdmin(token)
    });
  }

  if (request.method === "GET" && url.pathname === "/api/admin/families") {
    const adminContext = resolvePlatformAdminContext({
      repository,
      headers: request.headers
    });
    return sendJson(
      response,
      200,
      authService.listPlatformFamilies(adminContext, {
        limit: Number(url.searchParams.get("limit") || 100)
      })
    );
  }

  const adminFamilyMatch = url.pathname.match(
    /^\/api\/admin\/families\/(\d+)$/
  );
  if (adminFamilyMatch && request.method === "GET") {
    const adminContext = resolvePlatformAdminContext({
      repository,
      headers: request.headers
    });
    return sendJson(
      response,
      200,
      authService.getPlatformFamily(
        adminContext,
        parseId(adminFamilyMatch[1])
      )
    );
  }

  const adminFamilyStatusMatch = url.pathname.match(
    /^\/api\/admin\/families\/(\d+)\/status$/
  );
  if (adminFamilyStatusMatch && request.method === "PATCH") {
    const adminContext = resolvePlatformAdminContext({
      repository,
      headers: request.headers
    });
    const body = await readJson(request);
    return sendJson(
      response,
      200,
      authService.setPlatformFamilyStatus(
        adminContext,
        parseId(adminFamilyStatusMatch[1]),
        { status: body.status }
      )
    );
  }

  const adminDeviceRevokeMatch = url.pathname.match(
    /^\/api\/admin\/devices\/(\d+)\/revoke$/
  );
  if (adminDeviceRevokeMatch && request.method === "POST") {
    const adminContext = resolvePlatformAdminContext({
      repository,
      headers: request.headers
    });
    return sendJson(
      response,
      200,
      authService.revokePlatformDevice(
        adminContext,
        parseId(adminDeviceRevokeMatch[1])
      )
    );
  }

  if (request.method === "GET" && url.pathname === "/api/admin/feature-flags") {
    const adminContext = resolvePlatformAdminContext({
      repository,
      headers: request.headers
    });
    return sendJson(
      response,
      200,
      authService.listPlatformFeatureFlags(adminContext)
    );
  }

  const adminFeatureFlagMatch = url.pathname.match(
    /^\/api\/admin\/feature-flags\/([a-z0-9_]+)$/
  );
  if (adminFeatureFlagMatch && request.method === "PATCH") {
    const adminContext = resolvePlatformAdminContext({
      repository,
      headers: request.headers
    });
    const body = await readJson(request);
    return sendJson(
      response,
      200,
      authService.setPlatformFeatureFlag(
        adminContext,
        adminFeatureFlagMatch[1],
        { enabled: body.enabled }
      )
    );
  }

  if (request.method === "GET" && url.pathname === "/api/admin/audit") {
    const adminContext = resolvePlatformAdminContext({
      repository,
      headers: request.headers
    });
    return sendJson(
      response,
      200,
      authService.listPlatformAudit(adminContext, {
        limit: Number(url.searchParams.get("limit") || 50),
        action: url.searchParams.get("action")
      })
    );
  }

  if (request.method === "POST" && url.pathname === "/api/admin/invite-codes") {
    const adminContext = resolvePlatformAdminContext({
      repository,
      headers: request.headers
    });
    const body = await readJson(request);
    return sendJson(
      response,
      201,
      authService.createInviteCode(adminContext, {
        maxUses: body.maxUses ?? 1,
        expiresAt: body.expiresAt,
        ttlDays: body.ttlDays ?? 7
      })
    );
  }

  if (request.method === "GET" && url.pathname === "/api/admin/invite-codes") {
    const adminContext = resolvePlatformAdminContext({
      repository,
      headers: request.headers
    });
    return sendJson(
      response,
      200,
      authService.listInviteCodes(adminContext, {
        limit: Number(url.searchParams.get("limit") || 50)
      })
    );
  }

  const adminInviteRevokeMatch = url.pathname.match(
    /^\/api\/admin\/invite-codes\/(\d+)\/revoke$/
  );
  if (adminInviteRevokeMatch && request.method === "POST") {
    const adminContext = resolvePlatformAdminContext({
      repository,
      headers: request.headers
    });
    return sendJson(response, 200, {
      revoked: authService.revokeInviteCode(
        adminContext,
        parseId(adminInviteRevokeMatch[1])
      )
    });
  }

  const adminFamilyQuotaMatch = url.pathname.match(
    /^\/api\/admin\/families\/(\d+)\/quota$/
  );
  if (adminFamilyQuotaMatch && request.method === "PATCH") {
    const adminContext = resolvePlatformAdminContext({
      repository,
      headers: request.headers
    });
    const body = await readJson(request);
    return sendJson(
      response,
      200,
      authService.updateFamilyQuota(adminContext, parseId(adminFamilyQuotaMatch[1]), {
        maxChildren: body.maxChildren,
        maxDevices: body.maxDevices
      })
    );
  }

  if (request.method === "GET" && url.pathname === "/api/admin/question-bank") {
    const adminContext = resolvePlatformAdminContext({
      repository,
      headers: request.headers
    });
    const subjectValue = url.searchParams.get("subject");
    return sendJson(
      response,
      200,
      authService.listPublicQuestions(adminContext, {
        subject: subjectValue ? parseQuestionSubject(subjectValue) : null,
        grade: url.searchParams.get("grade"),
        includeRetired: url.searchParams.get("includeRetired") === "true",
        limit: Number(url.searchParams.get("limit") || 100)
      })
    );
  }

  if (request.method === "POST" && url.pathname === "/api/admin/question-bank") {
    const adminContext = resolvePlatformAdminContext({
      repository,
      headers: request.headers
    });
    const body = await readJson(request);
    if (!body.content || typeof body.content !== "object") {
      throw new HttpError(400, "题目内容必须是对象");
    }
    const subject = parseQuestionSubject(body.subject);
    return sendJson(
      response,
      201,
      authService.createPublicQuestion(adminContext, {
        subject,
        grade: body.grade === undefined ? null : body.grade,
        content: body.content,
        textbookAlignments: body.textbookAlignments,
        contentTags: body.contentTags,
        source: body.source,
        copyright: body.copyright,
        license: body.license
      })
    );
  }

  const adminQuestionVersionMatch = url.pathname.match(
    /^\/api\/admin\/question-bank\/(\d+)\/versions$/
  );
  if (adminQuestionVersionMatch && request.method === "POST") {
    const adminContext = resolvePlatformAdminContext({
      repository,
      headers: request.headers
    });
    const body = await readJson(request);
    if (!body.content || typeof body.content !== "object") {
      throw new HttpError(400, "题目内容必须是对象");
    }
    return sendJson(
      response,
      201,
      authService.addPublicQuestionVersion(
        adminContext,
        parseId(adminQuestionVersionMatch[1]),
        {
          content: body.content,
          status: body.status,
          source: body.source,
          copyright: body.copyright,
          license: body.license
        }
      )
    );
  }

  const adminQuestionPublishMatch = url.pathname.match(
    /^\/api\/admin\/question-bank\/(\d+)\/publish$/
  );
  if (adminQuestionPublishMatch && request.method === "POST") {
    const adminContext = resolvePlatformAdminContext({
      repository,
      headers: request.headers
    });
    return sendJson(
      response,
      200,
      authService.publishPublicQuestion(
        adminContext,
        parseId(adminQuestionPublishMatch[1])
      )
    );
  }

  const adminQuestionRetireMatch = url.pathname.match(
    /^\/api\/admin\/question-bank\/(\d+)\/retire$/
  );
  if (adminQuestionRetireMatch && request.method === "POST") {
    const adminContext = resolvePlatformAdminContext({
      repository,
      headers: request.headers
    });
    return sendJson(
      response,
      200,
      authService.retirePublicQuestion(
        adminContext,
        parseId(adminQuestionRetireMatch[1])
      )
    );
  }

  if (request.method === "GET" && url.pathname === "/api/question-bank") {
    const subjectValue = url.searchParams.get("subject");
    const studentIdValue = url.searchParams.get("studentId");
    const textbookIdValue = url.searchParams.get("textbookId");
    const studentId = studentIdValue ? parseId(studentIdValue) : null;
    if (studentId) requireFamilyStudent(studentId);
    return sendJson(
      response,
      200,
      repository.listQuestionBankQuestions({
        scope: url.searchParams.get("scope") || null,
        subject: subjectValue ? parseQuestionSubject(subjectValue) : null,
        grade: url.searchParams.get("grade"),
        studentId,
        textbookId: textbookIdValue ? parseId(textbookIdValue) : null
      })
    );
  }

  const questionBankMatch = url.pathname.match(
    /^\/api\/question-bank\/(\d+)$/
  );
  if (questionBankMatch && request.method === "GET") {
    const question = repository.getQuestionBankQuestion(
      parseId(questionBankMatch[1]),
      { includeContent: true }
    );
    if (!question) throw new HttpError(404, "没有找到这道题目");
    return sendJson(response, 200, question);
  }

  if (request.method === "GET" && url.pathname === "/api/tools") {
    return sendJson(response, 200, {
      tools: learningTools.listTools("ui")
    });
  }

  if (request.method === "GET" && url.pathname === "/api/ai/status") {
    return sendJson(response, 200, diagnosisAgent.status());
  }

  if (request.method === "POST" && url.pathname === "/api/ai/test") {
    return sendJson(response, 200, await diagnosisAgent.testConnection());
  }

  if (request.method === "GET" && url.pathname === "/api/bootstrap") {
    const curriculum = repository.getCurriculumBaseData();
    return sendJson(response, 200, {
      student: curriculum.student,
      knowledgePoints: curriculum.knowledgePoints,
      currentTextbook: curriculum.currentTextbook,
      textbooks: curriculum.textbooks,
      mappingVersion: curriculum.mappingVersion
    });
  }

  if (request.method === "GET" && url.pathname === "/api/question-tags") {
    const subject = parseQuestionSubject(url.searchParams.get("subject"));
    const rawQuery = url.searchParams.get("query");
    const query =
      rawQuery === null ? null : normalizeQuestionTag(rawQuery).name;
    return sendJson(
      response,
      200,
      repository.listQuestionTagSuggestions({
        query,
        limit: parseQuestionTagLimit(url.searchParams.get("limit")),
        subject
      })
    );
  }

  if (request.method === "GET" && url.pathname === "/api/questions") {
    const subject = parseQuestionSubject(url.searchParams.get("subject"));
    const rawTag = url.searchParams.get("tag");
    const groupedParam = url.searchParams.get("grouped");
    if (
      groupedParam !== null &&
      groupedParam !== "true" &&
      groupedParam !== "false"
    ) {
      throw new HttpError(400, "grouped 必须为 true 或 false");
    }
    const questions = repository.listQuestions({
      category: optionalText(url.searchParams.get("category"), 40) || null,
      tag: rawTag === null ? null : normalizeQuestionTag(rawTag).name,
      subject,
      questionType: optionalText(url.searchParams.get("questionType"), 50),
      grouped:
        groupedParam === null ? null : groupedParam === "true"
    });
    return sendJson(response, 200, {
      total: questions.length,
      questions
    });
  }

  if (request.method === "POST" && url.pathname === "/api/question-groups") {
    const body = await readJson(request);
    return sendJson(
      response,
      201,
      repository.createQuestionGroup({
        subject: body.subject,
        title: optionalText(body.title, 200),
        groupType: optionalText(body.groupType, 40) || "general",
        sourceAttachmentId:
          body.sourceAttachmentId === undefined ||
          body.sourceAttachmentId === null
            ? null
            : parseId(body.sourceAttachmentId)
      })
    );
  }

  const questionGroupItemMatch = url.pathname.match(
    /^\/api\/question-groups\/(\d+)\/items\/(\d+)$/
  );
  if (questionGroupItemMatch && request.method === "DELETE") {
    const removed = repository.removeQuestionGroupItem(
      parseId(questionGroupItemMatch[1]),
      parseId(questionGroupItemMatch[2])
    );
    if (!removed) throw new HttpError(404, "题组中没有这道题");
    return sendJson(response, 200, { removed: true });
  }

  const questionGroupItemsMatch = url.pathname.match(
    /^\/api\/question-groups\/(\d+)\/items$/
  );
  if (questionGroupItemsMatch && request.method === "POST") {
    const body = await readJson(request);
    if (!Array.isArray(body.questionIds) || !body.questionIds.length) {
      throw new HttpError(400, "questionIds 不能为空");
    }
    if (body.questionIds.length > 200) {
      throw new HttpError(400, "单次最多添加 200 道题");
    }
    return sendJson(
      response,
      200,
      repository.addQuestionGroupItems(
        parseId(questionGroupItemsMatch[1]),
        body.questionIds.map(parseId)
      )
    );
  }

  const questionGroupMatch = url.pathname.match(
    /^\/api\/question-groups\/(\d+)$/
  );
  if (questionGroupMatch && request.method === "GET") {
    const group = repository.getQuestionGroup(parseId(questionGroupMatch[1]));
    if (!group) throw new HttpError(404, "没有找到这个题组");
    return sendJson(response, 200, group);
  }
  if (questionGroupMatch && request.method === "PATCH") {
    const body = await readJson(request);
    if (
      !Object.hasOwn(body, "title") &&
      !Object.hasOwn(body, "groupType")
    ) {
      throw new HttpError(400, "至少提供一个要修改的字段");
    }
    const group = repository.updateQuestionGroup(
      parseId(questionGroupMatch[1]),
      {
        title:
          body.title === undefined ? undefined : optionalText(body.title, 200),
        groupType:
          body.groupType === undefined
            ? undefined
            : optionalText(body.groupType, 40)
      }
    );
    if (!group) throw new HttpError(404, "没有找到这个题组");
    return sendJson(response, 200, group);
  }
  if (questionGroupMatch && request.method === "DELETE") {
    const deleted = repository.deleteQuestionGroup(
      parseId(questionGroupMatch[1])
    );
    if (!deleted) throw new HttpError(404, "没有找到这个题组");
    return sendJson(response, 200, { deleted: true });
  }

  if (request.method === "POST" && url.pathname === "/api/questions/scans") {
    const body = await readJson(request);
    const subject = assertQuestionScanSupported(body.subject);
    const attachmentIds = parseAttachmentIds(body.attachmentIds);
    if (attachmentIds.length !== 1) {
      throw new HttpError(
        400,
        "首期只支持单页单图，多图请分别扫描",
        { code: "SCAN_SINGLE_IMAGE_ONLY" }
      );
    }
    const scanMode = String(body.scanMode || "single");
    if (!["single", "multi"].includes(scanMode)) {
      throw new HttpError(400, "扫描模式无效");
    }
    const idempotencyKey = optionalText(
      firstHeaderValue(request.headers["idempotency-key"]),
      200
    );
    if (!idempotencyKey) {
      throw new HttpError(400, "创建扫描任务必须提供 Idempotency-Key", {
        code: "IDEMPOTENCY_KEY_REQUIRED"
      });
    }
    const requestFingerprint = createHash("sha256")
      .update(
        JSON.stringify({
          subject,
          scanMode,
          attachmentIds: [...attachmentIds].sort((left, right) => left - right)
        })
      )
      .digest("hex");
    const queued = await enqueueQuestionScan({
      repository,
      subject,
      attachmentIds,
      scanMode,
      idempotencyKey,
      requestFingerprint
    });
    questionScanWorker.enqueue(queued.scan.id);
    return sendJson(response, 202, {
      scanId: queued.scan.id,
      status: queued.scan.status,
      statusUrl: `/api/questions/scans/${queued.scan.id}`
    });
  }

  const scanImageMatch = url.pathname.match(
    /^\/api\/questions\/scans\/(\d+)\/candidates\/(\d+)\/image$/
  );
  if (scanImageMatch && request.method === "GET") {
    requireQuestionScanAccess(parseId(scanImageMatch[1]));
    const context = repository.getQuestionScanImageContext(
      parseId(scanImageMatch[1]),
      parseId(scanImageMatch[2])
    );
    if (!context) throw new HttpError(404, "没有找到候选图片");
    const buffer = attachmentStore.read(context.storageKey);
    const width = Number(context.width);
    const height = Number(context.height);
    const left = Math.max(
      0,
      Math.min(width - 1, Math.round(context.region.x * width))
    );
    const top = Math.max(
      0,
      Math.min(height - 1, Math.round(context.region.y * height))
    );
    const cropWidth = Math.max(
      1,
      Math.min(width - left, Math.round(context.region.width * width))
    );
    const cropHeight = Math.max(
      1,
      Math.min(height - top, Math.round(context.region.height * height))
    );
    const image = await sharp(buffer)
      .rotate()
      .extract({
        left,
        top,
        width: cropWidth,
        height: cropHeight
      })
      .png()
      .toBuffer();
    response.writeHead(200, {
      "Content-Type": "image/png",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff"
    });
    response.end(image);
    return;
  }

  const scanSelectionMatch = url.pathname.match(
    /^\/api\/questions\/scans\/(\d+)\/selection$/
  );
  if (scanSelectionMatch && request.method === "POST") {
    requireQuestionScanAccess(parseId(scanSelectionMatch[1]));
    const body = await readJson(request);
    return sendJson(
      response,
      200,
      repository.updateQuestionScanSelection(parseId(scanSelectionMatch[1]), {
        action: optionalText(body.action, 40),
        candidateId:
          body.candidateId === undefined || body.candidateId === null
          ? null
          : parseId(body.candidateId)
      })
    );
  }

  const scanImportMatch = url.pathname.match(
    /^\/api\/questions\/scans\/(\d+)\/import$/
  );
  if (scanImportMatch && request.method === "POST") {
    requireQuestionScanAccess(parseId(scanImportMatch[1]));
    const body = await readJson(request);
    const idempotencyKey = firstHeaderValue(
      request.headers["idempotency-key"]
    );
    if (!idempotencyKey) {
      throw new HttpError(400, "导入必须提供 Idempotency-Key", {
        code: "IDEMPOTENCY_KEY_REQUIRED"
      });
    }
    if (!Array.isArray(body.candidateIds) || !body.candidateIds.length) {
      throw new HttpError(400, "请先选择要导入的题目");
    }
    if (body.candidateIds.length > 20) {
      throw new HttpError(400, "单次最多导入 20 道题");
    }
    if (
      !body.expectedVersions ||
      typeof body.expectedVersions !== "object" ||
      Array.isArray(body.expectedVersions)
    ) {
      throw new HttpError(400, "导入必须提供 expectedVersions");
    }
    for (const candidateId of body.candidateIds) {
      const version = Number(body.expectedVersions[String(parseId(candidateId))]);
      if (!Number.isInteger(version) || version <= 0) {
        throw new HttpError(400, "每个候选都必须提供有效的 expectedVersion");
      }
    }
    return sendJson(
      response,
      200,
      await importQuestionScan({
        repository,
        attachmentStore,
        scanId: parseId(scanImportMatch[1]),
        candidateIds: body.candidateIds.map(parseId),
        expectedVersions: body.expectedVersions,
        tags: body.tags === undefined ? [] : body.tags,
        idempotencyKey,
        questionGroupId:
          body.questionGroupId === undefined ||
          body.questionGroupId === null
            ? null
            : parseId(body.questionGroupId),
        createGroup:
          typeof body.createGroup === "boolean"
            ? body.createGroup
            : undefined,
        groupTitle: optionalText(body.groupTitle, 200),
        groupType: optionalText(body.groupType, 40)
      })
    );
  }

  const scanAnalyzeMatch = url.pathname.match(
    /^\/api\/questions\/scans\/(\d+)\/analyze$/
  );
  if (scanAnalyzeMatch && request.method === "POST") {
    requireQuestionScanAccess(parseId(scanAnalyzeMatch[1]));
    const body = await readJson(request);
    if (!Array.isArray(body.candidateIds) || !body.candidateIds.length) {
      throw new HttpError(400, "请先勾选要分析的题目");
    }
    if (body.candidateIds.length > 20) {
      throw new HttpError(400, "单次最多分析 20 道题");
    }
    const queued = await enqueueQuestionAnalysis({
      repository,
      scanId: parseId(scanAnalyzeMatch[1]),
      candidateIds: body.candidateIds.map(parseId)
    });
    if (queued.queued) {
      questionScanWorker.enqueue(queued.scan.id);
    }
    return sendJson(response, 202, {
      scanId: queued.scan.id,
      status: queued.scan.status,
      statusUrl: `/api/questions/scans/${queued.scan.id}`
    });
  }

  const scanManualCandidateMatch = url.pathname.match(
    /^\/api\/questions\/scans\/(\d+)\/candidates$/
  );
  if (scanManualCandidateMatch && request.method === "POST") {
    requireQuestionScanAccess(parseId(scanManualCandidateMatch[1]));
    const body = await readJson(request);
    const text = optionalText(body.text, 5000);
    if (!text) throw new HttpError(400, "手工补录必须填写题干");
    return sendJson(
      response,
      201,
      repository.addManualQuestionScanCandidate(
        parseId(scanManualCandidateMatch[1]),
        {
        text,
        questionType: optionalText(body.questionType, 50) || "general",
        calculationLayout:
          body.calculationLayout === undefined ||
          body.calculationLayout === null
            ? null
            : String(body.calculationLayout),
        questionNo:
          body.questionNo === undefined ? null : parseId(body.questionNo),
        parts: body.parts,
        suggestedAnswer: optionalText(body.suggestedAnswer, 2000),
        studentAnswer: optionalText(body.studentAnswer, 2000),
        region: body.region
        }
      )
    );
  }

  const scanCandidateActionMatch = url.pathname.match(
    /^\/api\/questions\/scans\/(\d+)\/candidates\/(\d+)\/(confirm|exclude|restore|split|merge)$/
  );
  if (scanCandidateActionMatch && request.method === "POST") {
    const scanId = parseId(scanCandidateActionMatch[1]);
    requireQuestionScanAccess(scanId);
    const candidateId = parseId(scanCandidateActionMatch[2]);
    const action = scanCandidateActionMatch[3];
    const body = await readJson(request);
    const expectedVersion = Number(body.expectedVersion);
    if (!Number.isInteger(expectedVersion) || expectedVersion <= 0) {
      throw new HttpError(400, "expectedVersion 必须是正整数");
    }
    const reviewedBy =
      optionalText(request.headers["x-actor-id"], 100) || "student";
    if (action === "confirm") {
      return sendJson(
        response,
        200,
        repository.confirmQuestionScanCandidate(scanId, candidateId, {
          expectedVersion,
          reviewedBy
        })
      );
    }
    if (action === "exclude") {
      return sendJson(
        response,
        200,
        repository.excludeQuestionScanCandidate(scanId, candidateId, {
          expectedVersion,
          reviewedBy
        })
      );
    }
    if (action === "restore") {
      return sendJson(
        response,
        200,
        repository.restoreQuestionScanCandidate(scanId, candidateId, {
          expectedVersion,
          reviewedBy
        })
      );
    }
    if (action === "split") {
      if (!Array.isArray(body.regions)) {
        throw new HttpError(400, "regions 必须是数组");
      }
      return sendJson(
        response,
        200,
        repository.splitQuestionScanCandidate(scanId, candidateId, {
          expectedVersion,
          regions: body.regions,
          reviewedBy
        })
      );
    }
    if (!Array.isArray(body.candidateIds)) {
      throw new HttpError(400, "candidateIds 必须是数组");
    }
    return sendJson(
      response,
      200,
      repository.mergeQuestionScanCandidates(scanId, candidateId, {
        expectedVersion,
        candidateIds: body.candidateIds.map(parseId),
        reviewedBy
      })
    );
  }

  const scanCandidateMatch = url.pathname.match(
    /^\/api\/questions\/scans\/(\d+)\/candidates\/(\d+)$/
  );
  if (scanCandidateMatch && request.method === "PATCH") {
    requireQuestionScanAccess(parseId(scanCandidateMatch[1]));
    const body = await readJson(request);
    if (Object.hasOwn(body, "reviewStatus")) {
      throw new HttpError(
        400,
        "审核状态只能通过确认、排除或恢复接口修改",
        { code: "REVIEW_STATUS_IMMUTABLE" }
      );
    }
    if (Object.hasOwn(body, "excluded")) {
      throw new HttpError(
        400,
        "请使用独立的排除或恢复接口",
        { code: "REVIEW_STATUS_IMMUTABLE" }
      );
    }
    if (
      Object.hasOwn(body, "pendingReasons") ||
      Object.hasOwn(body, "answerPending")
    ) {
      throw new HttpError(
        400,
        "待确认项由服务端校验生成，不能直接修改",
        { code: "CANDIDATE_FAILURES_IMMUTABLE" }
      );
    }
    const expectedVersion = Number(body.expectedVersion);
    if (!Number.isInteger(expectedVersion) || expectedVersion <= 0) {
      throw new HttpError(400, "expectedVersion 必须是正整数");
    }
    const input = {};
    input.expectedVersion = expectedVersion;
    if (Object.hasOwn(body, "text")) {
      input.text = optionalText(body.text, 5000);
    }
    if (Object.hasOwn(body, "questionType")) {
      input.questionType = parseQuestionType(scan.subject, body.questionType);
    }
    if (Object.hasOwn(body, "calculationLayout")) {
      const calculationLayout =
        body.calculationLayout === null || body.calculationLayout === ""
          ? null
          : String(body.calculationLayout).trim();
      if (
        calculationLayout !== null &&
        !CALCULATION_LAYOUTS.includes(calculationLayout)
      ) {
        throw new HttpError(400, "计算形式无效");
      }
      input.calculationLayout = calculationLayout;
    }
    if (Object.hasOwn(body, "studentAnswer")) {
      input.studentAnswer = optionalText(body.studentAnswer, 2000);
    }
    if (Object.hasOwn(body, "solutionThought")) {
      input.solutionThought = optionalText(body.solutionThought, 4000);
    }
    if (Object.hasOwn(body, "solutionSteps")) {
      input.solutionSteps = parseSolutionSteps(body.solutionSteps);
    }
    if (Object.hasOwn(body, "suggestedAnswer")) {
      input.suggestedAnswer = optionalText(body.suggestedAnswer, 2000);
    }
    if (Object.hasOwn(body, "parts")) {
      if (
        !Array.isArray(body.parts) ||
        body.parts.length === 0 ||
        body.parts.length > 20
      ) {
        throw new HttpError(400, "小问数量必须为 1～20 个");
      }
      input.parts = body.parts.map((part, index) => {
        if (!part || typeof part !== "object" || Array.isArray(part)) {
          throw new HttpError(400, `小问 ${index + 1} 格式无效`);
        }
        const answerType = String(part.answerType || "auto");
        if (!SCAN_ANSWER_TYPES.has(answerType)) {
          throw new HttpError(400, `小问 ${index + 1} 答案类型无效`);
        }
        const confidence =
          part.confidence === null || part.confidence === undefined
            ? null
            : Number(part.confidence);
        if (
          confidence !== null &&
          (!Number.isFinite(confidence) || confidence < 0 || confidence > 1)
        ) {
          throw new HttpError(400, `小问 ${index + 1} 置信度无效`);
        }
        if (
          part.pendingReasons !== undefined &&
          !Array.isArray(part.pendingReasons)
        ) {
          throw new HttpError(400, `小问 ${index + 1} 待确认项无效`);
        }
        const calculationLayout =
          part.calculationLayout === undefined ||
          part.calculationLayout === null ||
          part.calculationLayout === ""
            ? null
            : String(part.calculationLayout).trim();
        if (
          calculationLayout &&
          !CALCULATION_LAYOUTS.includes(calculationLayout)
        ) {
          throw new HttpError(
            400,
            `小问 ${index + 1} 计算形式无效`
          );
        }
        return {
          partNo: index + 1,
          label: optionalText(part.label, 50),
          prompt: optionalText(part.prompt, 2000),
          studentAnswer: optionalText(part.studentAnswer, 2000),
          suggestedAnswer: optionalText(part.suggestedAnswer, 2000),
          answerType,
          calculationLayout,
          confidence,
          pendingReasons: (part.pendingReasons || [])
            .slice(0, 20)
            .map((reason) => optionalText(reason, 100))
            .filter(Boolean),
          answerSource:
            part.answerSource === "user_confirmed"
              ? "user_confirmed"
              : "system_suggested",
          origin: ["printed", "handwritten", "model", "user"].includes(
            part.origin
          )
            ? part.origin
            : "user",
          suggestedAnswerOrigin:
            part.answerSource === "user_confirmed" ? "user" : "model",
          answerReviewStatus:
            part.answerSource === "user_confirmed"
              ? "confirmed"
              : "pending"
        };
      });
    }
    if (Object.hasOwn(body, "options")) {
      if (!Array.isArray(body.options) || body.options.length > 20) {
        throw new HttpError(400, "选项格式无效");
      }
      input.options = body.options.map((option, index) => ({
        position: index + 1,
        label: optionalText(option?.label, 20),
        text: optionalText(option?.text, 2000)
      }));
    }
    if (Object.hasOwn(body, "region")) {
      input.region = body.region;
    }
    input.reviewedBy =
      optionalText(request.headers["x-actor-id"], 100) || "student";
    return sendJson(
      response,
      200,
      repository.updateQuestionScanCandidate(
        parseId(scanCandidateMatch[1]),
        parseId(scanCandidateMatch[2]),
        input
      )
    );
  }

  const scanCancelMatch = url.pathname.match(
    /^\/api\/questions\/scans\/(\d+)\/cancel$/
  );
  if (scanCancelMatch && request.method === "POST") {
    requireQuestionScanAccess(parseId(scanCancelMatch[1]));
    return sendJson(
      response,
      200,
      questionScanWorker.cancel(parseId(scanCancelMatch[1]))
    );
  }

  const scanMatch = url.pathname.match(/^\/api\/questions\/scans\/(\d+)$/);
  if (scanMatch && request.method === "GET") {
    const scan = repository.getQuestionScan(parseId(scanMatch[1]));
    if (!scan) throw new HttpError(404, "没有找到这次扫描任务");
    return sendJson(response, 200, scan);
  }

  const questionMatch = url.pathname.match(/^\/api\/questions\/(\d+)$/);
  if (questionMatch && request.method === "GET") {
    const question = repository.getQuestion(parseId(questionMatch[1]));
    if (!question) throw new HttpError(404, "没有找到这道题目");
    return sendJson(response, 200, question);
  }

  const questionTagsMatch = url.pathname.match(
    /^\/api\/questions\/(\d+)\/tags$/
  );
  if (questionTagsMatch && request.method === "PUT") {
    const body = await readJson(request);
    if (!Array.isArray(body.tags)) {
      throw new HttpError(400, "tags 必须是数组");
    }
    return sendJson(
      response,
      200,
      repository.replaceQuestionTags(parseId(questionTagsMatch[1]), body.tags)
    );
  }

  if (request.method === "GET" && url.pathname === "/api/curriculum") {
    const studentIdParam = url.searchParams.get("studentId");
    const studentId = studentIdParam ? parseId(studentIdParam) : null;
    if (studentId) requireFamilyStudent(studentId);
    return sendJson(response, 200, repository.getCurriculumBaseData(studentId));
  }

  if (
    request.method === "GET" &&
    url.pathname === "/api/curriculum/unmapped"
  ) {
    const studentIdParam = url.searchParams.get("studentId");
    const studentId = studentIdParam ? parseId(studentIdParam) : null;
    if (studentId) requireFamilyStudent(studentId);
    const student = repository.getStudent(studentId);
    const items = repository.getUnmappedCurriculumMistakes(studentId);
    return sendJson(response, 200, {
      items,
      targetPoints: student?.textbook
        ? repository.getCurriculumPoints(student.textbook.id)
        : []
    });
  }

  if (
    request.method === "POST" &&
    url.pathname === "/api/curriculum/switch/preview"
  ) {
    const body = await readJson(request);
    const studentId = body.studentId === undefined ? null : parseId(body.studentId);
    if (studentId) requireFamilyStudent(studentId);
    const targetTextbookId = parseId(body.targetTextbookId);
    return sendJson(
      response,
      200,
      repository.buildCurriculumSwitchPreview({ studentId, targetTextbookId })
    );
  }

  if (
    request.method === "POST" &&
    url.pathname === "/api/curriculum/switch/execute"
  ) {
    const body = await readJson(request);
    const studentId = body.studentId === undefined ? null : parseId(body.studentId);
    if (studentId) requireFamilyStudent(studentId);
    const idempotencyKey = request.headers["idempotency-key"];
    if (!idempotencyKey) {
      throw new HttpError(400, "切换教材请求缺少幂等键");
    }
    const mappingChoices =
      body.mappingChoices && typeof body.mappingChoices === "object"
        ? body.mappingChoices
        : {};
    const result = repository.executeCurriculumSwitch({
      studentId,
      targetTextbookId: parseId(body.targetTextbookId),
      previewToken: requireText(body.previewToken, "预演凭证", 128),
      mappingChoices,
      confirmUnmapped: body.confirmUnmapped === true,
      confirmCrossGrade: body.confirmCrossGrade === true,
      gradeChangeReason: optionalText(body.gradeChangeReason, 200),
      idempotencyKey,
      actor: optionalText(body.actor, 100),
      confirmer: optionalText(body.confirmer, 100)
    });
    if (!result.idempotentReplay && !result.alreadyCurrent) {
      const targetStudentId = result.studentId ?? studentId;
      repository.insertAuditEvent({
        familyId: request.tenantContext.familyId,
        actorType: "parent",
        actorId: request.tenantContext.userId,
        action: "student.curriculum_switched",
        targetType: "student",
        targetId: targetStudentId,
        before: { textbookId: result.fromTextbook?.id ?? null },
        after: {
          textbookId: result.toTextbook?.id ?? null,
          gradeChange: result.result?.gradeChange ?? null,
          switchLogId: result.id
        }
      });
    }
    return sendJson(response, 200, result);
  }

  if (request.method === "GET" && url.pathname === "/api/curriculum/switches") {
    const mistakeId = url.searchParams.get("mistakeId");
    const studentIdParam = url.searchParams.get("studentId");
    const studentId = studentIdParam ? parseId(studentIdParam) : null;
    if (studentId) requireFamilyStudent(studentId);
    return sendJson(
      response,
      200,
      repository.getCurriculumSwitchLogs({
        studentId,
        mistakeId: mistakeId ? parseId(mistakeId) : null,
        limit: Number(url.searchParams.get("limit") || 20)
      })
    );
  }

  const curriculumResolveMatch = url.pathname.match(
    /^\/api\/curriculum\/mistakes\/(\d+)\/resolve$/
  );
  if (curriculumResolveMatch && request.method === "POST") {
    const body = await readJson(request);
    const studentId = body.studentId === undefined ? null : parseId(body.studentId);
    if (studentId) requireFamilyStudent(studentId);
    const idempotencyKey = request.headers["idempotency-key"];
    if (!idempotencyKey) {
      throw new HttpError(400, "未映射处理请求缺少幂等键");
    }
    return sendJson(
      response,
      200,
      repository.assignMistakeCurriculum({
        studentId,
        mistakeId: parseId(curriculumResolveMatch[1]),
        targetCurriculumPointId: parseId(body.targetCurriculumPointId),
        idempotencyKey,
        actor: optionalText(body.actor, 100),
        confirmer: optionalText(body.confirmer, 100)
      })
    );
  }

  if (request.method === "POST" && url.pathname === "/api/attachments") {
    const kind = url.searchParams.get("kind") || "question";
    if (!["question", "part", "draft", "answer"].includes(kind)) {
      throw new HttpError(400, "图片用途无效");
    }
    const buffer = await readBinary(request);
    const encodedName = request.headers["x-original-name"];
    let originalName = "";
    if (typeof encodedName === "string") {
      try {
        originalName = decodeURIComponent(encodedName);
      } catch {
        originalName = "";
      }
    }
    const saved = attachmentStore.save(buffer, {
      declaredMime: request.headers["content-type"],
      originalName,
      kind
    });
    try {
      return sendJson(response, 201, repository.insertAttachment(saved));
    } catch (error) {
      repository.removeAttachmentFiles([saved.storageKey]);
      throw error;
    }
  }

  const attachmentOcrBoxesMatch = url.pathname.match(
    /^\/api\/attachments\/(\d+)\/ocr-boxes$/
  );
  if (attachmentOcrBoxesMatch && request.method === "POST") {
    const body = await readJson(request);
    const subject = assertQuestionScanSupported(body.subject);
    const attachment = repository.getAttachment(
      parseId(attachmentOcrBoxesMatch[1]),
      { includeStorageKey: true }
    );
    if (!attachment) {
      throw new HttpError(404, "没有找到这张验证图片");
    }
    if (!questionScanner.ocrClient?.isConfigured()) {
      throw new HttpError(503, "内部 OCR 未配置");
    }
    const content = readAttachmentContent(attachment, attachmentStore, {
      variant: "original"
    });
    const result = await questionScanner.ocrClient.recognize({
      buffer: content.buffer,
      mimeType: content.mimeType
    });
    const grouped = await questionScanner.scan({
      mode: "multi",
      ocrResults: [result]
    });
    return sendJson(response, 200, {
      subject,
      provider: result.provider,
      engine: result.engine,
      model: result.model,
      version: result.version,
      width: result.width,
      height: result.height,
      processingTimeMs: result.processingTimeMs,
      groupingProvider: grouped.provider,
      groupingModel: grouped.model,
      groupingPromptVersion: grouped.promptVersion,
      blocks: result.blocks.map((block) => ({
        id: block.id,
        order: block.order,
        text: block.text,
        bbox: block.bbox,
        confidence: block.confidence,
        region: block.region
      })),
      questions: grouped.candidates.map((candidate, index) => ({
        id: `q${index + 1}`,
        questionNo: candidate.questionNo || index + 1,
        text: candidate.text,
        confidence: candidate.confidence,
        region: candidate.region,
        pendingReasons: candidate.pendingReasons || [],
        sourceBlockIds: (candidate.sourceBlocks || []).map((block) => block.id)
      }))
    });
  }

  const attachmentOcrBoxesConfirmMatch = url.pathname.match(
    /^\/api\/attachments\/(\d+)\/ocr-boxes\/confirm$/
  );
  if (attachmentOcrBoxesConfirmMatch && request.method === "POST") {
    const body = await readJson(request);
    const subject = assertQuestionScanSupported(body.subject);
    return sendJson(
      response,
      200,
      await confirmQuestionScanBoxes({
        repository,
        attachmentStore,
        scanner: questionScanner,
        subject,
        attachmentId: parseId(attachmentOcrBoxesConfirmMatch[1]),
        scanMode: body.scanMode,
        selections: body.selections,
        ocr: body.ocr
      })
    );
  }

  const attachmentExtractMatch = url.pathname.match(
    /^\/api\/attachments\/(\d+)\/extract$/
  );
  if (attachmentExtractMatch && request.method === "POST") {
    await readJson(request);
    return sendJson(
      response,
      200,
      await extractAttachmentText({
        repository,
        attachmentStore,
        extractor: internalOcrTextExtractor,
        attachmentId: parseId(attachmentExtractMatch[1])
      })
    );
  }

  const attachmentCropMatch = url.pathname.match(
    /^\/api\/attachments\/(\d+)\/crop$/
  );
  if (attachmentCropMatch && request.method === "POST") {
    const buffer = await readBinary(request);
    const attachment = saveAttachmentCrop({
      repository,
      attachmentStore,
      attachmentId: parseId(attachmentCropMatch[1]),
      buffer,
      declaredMime: request.headers["content-type"],
      crop: {
        x: request.headers["x-crop-x"],
        y: request.headers["x-crop-y"],
        width: request.headers["x-crop-width"],
        height: request.headers["x-crop-height"],
        rotation: request.headers["x-crop-rotation"],
        sourceWidth: request.headers["x-crop-source-width"],
        sourceHeight: request.headers["x-crop-source-height"]
      }
    });
    return sendJson(response, 200, attachment);
  }

  if (attachmentCropMatch && request.method === "DELETE") {
    return sendJson(
      response,
      200,
      clearAttachmentCrop({
        repository,
        attachmentStore,
        attachmentId: parseId(attachmentCropMatch[1])
      })
    );
  }

  const attachmentMatch = url.pathname.match(/^\/api\/attachments\/(\d+)$/);
  if (attachmentMatch && request.method === "GET") {
    const attachment = repository.getAttachment(parseId(attachmentMatch[1]), {
      includeStorageKey: true
    });
    if (!attachment) throw new HttpError(404, "没有找到这张题目图片");
    let content;
    try {
      content = readAttachmentContent(attachment, attachmentStore, {
        variant: url.searchParams.get("variant") || "crop"
      });
    } catch {
      throw new HttpError(404, "题目图片文件不存在");
    }
    response.writeHead(200, {
      "Content-Type": content.mimeType,
      "Content-Length": content.buffer.length,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff"
    });
    return response.end(content.buffer);
  }

  if (attachmentMatch && request.method === "DELETE") {
    const result = repository.deleteUnboundAttachment(
      parseId(attachmentMatch[1])
    );
    if (result.missing) throw new HttpError(404, "没有找到这张题目图片");
    if (result.bound) {
      throw new HttpError(409, "图片已关联到错题，请通过修改错题移除");
    }
    if (result.referenced) {
      throw new HttpError(409, "图片仍被题目来源引用，不能删除");
    }
    repository.removeAttachmentFiles(
      result.storageKeys || [result.storageKey]
    );
    return sendJson(response, 200, { deleted: true });
  }

  if (request.method === "GET" && url.pathname === "/api/dashboard") {
    return sendJson(response, 200, repository.getDashboard());
  }

  if (request.method === "GET" && url.pathname === "/api/home/summary") {
    const studentId = currentVocabStudentId();
    const todayKey = shanghaiDateKey();
    // 累计学习天数需要全部历史，用最小日期作为查询下界。
    const sinceDateKey = "1970-01-01";
    const vocabTask = (subject) => {
      const today = vocabStore.reviewToday({ studentId, todayKey, subject });
      return {
        due: today.dueCount,
        deferred: today.deferredCount,
        reviewedToday: today.reviewedToday
      };
    };
    const stats = repository.getDashboard().stats;
    return sendJson(
      response,
      200,
      buildHomeSummary({
        todayKey,
        quote: selectDailyQuote(todayKey).text,
        tasks: {
          chinese: vocabTask("chinese"),
          english: vocabTask("english"),
          math: { due: stats.due, total: stats.total, mastered: stats.mastered }
        },
        mathDays: repository.listAttemptDays({ studentId, sinceDateKey }),
        vocabDays: vocabStore.listReviewDays({ studentId, sinceDateKey })
      })
    );
  }

  if (request.method === "GET" && url.pathname === "/api/operations/metrics") {
    if (request.tenantContext) {
      throw new HttpError(403, "运行指标仅平台管理员可访问", {
        code: "PLATFORM_ADMIN_REQUIRED"
      });
    }
    resolvePlatformAdminContext({
      repository,
      headers: request.headers
    });
    const to = url.searchParams.get("to")
      ? new Date(url.searchParams.get("to"))
      : new Date();
    const from = url.searchParams.get("from")
      ? new Date(url.searchParams.get("from"))
      : new Date(to.getTime() - 7 * 24 * 60 * 60 * 1000);
    if (Number.isNaN(to.getTime()) || Number.isNaN(from.getTime())) {
      throw new HttpError(400, "时间范围格式无效");
    }
    return sendJson(
      response,
      200,
      repository.buildOperationalMetrics({
        from: from.toISOString(),
        to: to.toISOString(),
        costPer1kInput: Number(url.searchParams.get("costPer1kInput") || 0),
        costPer1kOutput: Number(url.searchParams.get("costPer1kOutput") || 0)
      })
    );
  }

  if (request.method === "GET" && url.pathname === "/api/eink/queue") {
    response.setHeader("X-Content-Type-Options", "nosniff");
    return sendJson(
      response,
      200,
      einkPageService.getQueue(
        parseEinkLimit(url.searchParams.get("limit"))
      )
    );
  }

  if (request.method === "GET" && url.pathname === "/api/eink/dashboard") {
    response.setHeader("X-Content-Type-Options", "nosniff");
    const startedAt = Date.now();
    let dashboard;
    try {
      dashboard = await einkPageService.getDashboard();
    } catch (error) {
      console.info(
        `[eink-dashboard] status=${error.status || 500} ` +
          `cache=miss duration=${Date.now() - startedAt}ms`
      );
      throw error;
    }
    const notModified = etagMatches(
      request.headers["if-none-match"],
      dashboard.etag
    );
    if (notModified) {
      response.writeHead(304, {
        ETag: dashboard.etag,
        "X-Etag": dashboard.etag,
        "Cache-Control": "no-transform",
        "X-Content-Type-Options": "nosniff"
      });
      response.end();
    } else {
      response.writeHead(200, {
        "Content-Type": "application/octet-stream",
        "Content-Length": dashboard.frame.length,
        ETag: dashboard.etag,
        "X-Etag": dashboard.etag,
        "Cache-Control": "no-transform",
        "X-Content-Type-Options": "nosniff"
      });
      response.end(dashboard.frame);
    }
    console.info(
      `[eink-dashboard] status=${notModified ? 304 : 200} ` +
        `cache=${dashboard.cacheHit ? "hit" : "miss"} ` +
        `duration=${Date.now() - startedAt}ms`
    );
    return;
  }

  if (request.method === "GET" && url.pathname === "/api/eink/bundle") {
    response.setHeader("X-Content-Type-Options", "nosniff");
    const startedAt = Date.now();
    const mathLimit = parseEinkMathLimit(url.searchParams.get("mathLimit"));
    const studentId = currentVocabStudentId();
    const bundle = einkPageService.getBundle({ studentId, mathLimit });
    const notModified = etagMatches(
      request.headers["if-none-match"],
      bundle.etag
    );
    if (notModified) {
      response.writeHead(304, {
        ETag: bundle.etag,
        "X-Etag": bundle.etag,
        "Cache-Control": "no-transform",
        "X-Content-Type-Options": "nosniff"
      });
      response.end();
    } else {
      const body = JSON.stringify({
        version: bundle.version,
        date: bundle.date,
        generatedAt: bundle.generatedAt,
        dashboardUrl: bundle.dashboardUrl,
        playlist: bundle.playlist
      });
      response.writeHead(200, {
        "Content-Type": "application/json; charset=utf-8",
        "Content-Length": Buffer.byteLength(body),
        ETag: bundle.etag,
        "X-Etag": bundle.etag,
        "Cache-Control": "no-transform",
        "X-Content-Type-Options": "nosniff"
      });
      response.end(body);
    }
    console.info(
      `[eink-bundle] status=${notModified ? 304 : 200} ` +
        `mathLimit=${mathLimit} duration=${Date.now() - startedAt}ms`
    );
    return;
  }

  if (
    request.method === "GET" &&
    (url.pathname === "/api/eink/page" ||
      url.pathname === "/api/eink/preview")
  ) {
    response.setHeader("X-Content-Type-Options", "nosniff");
    const startedAt = Date.now();
    const id = parseEinkId(url.searchParams.get("id"));
    const mode = parseEinkMode(url.searchParams.get("mode"));
    let page;
    try {
      page = await einkPageService.getPage({ id, mode });
    } catch (error) {
      console.info(
        `[eink] id=${id} mode=${mode} status=${error.status || 500} ` +
          `cache=miss duration=${Date.now() - startedAt}ms`
      );
      throw error;
    }
    if (page.warning) {
      console.warn(
        `[eink] id=${id} mode=${mode} warning=${page.warning}`
      );
    }

    if (page.unfit) {
      const reasons = page.reasons || [];
      if (url.pathname === "/api/eink/page") {
        console.info(
          `[eink] id=${id} mode=${mode} status=409 ` +
            `unfit=${reasons.join(",") || "EINK_UNFIT"} ` +
            `cache=${page.cacheHit ? "hit" : "miss"} ` +
            `duration=${Date.now() - startedAt}ms`
        );
        return sendJson(response, 409, {
          error: "不适配墨水屏单页",
          code: "EINK_UNFIT",
          reasons
        });
      }
      response.writeHead(200, {
        "Content-Type": "image/png",
        "Content-Length": page.png.length,
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
        "X-Eink-Unfit": "1"
      });
      response.end(page.png);
      console.info(
        `[eink] id=${id} mode=${mode} status=200 preview=unfit ` +
          `cache=${page.cacheHit ? "hit" : "miss"} ` +
          `duration=${Date.now() - startedAt}ms`
      );
      return;
    }

    if (url.pathname === "/api/eink/page") {
      if (etagMatches(request.headers["if-none-match"], page.etag)) {
        response.writeHead(304, {
          ETag: page.etag,
          "X-Etag": page.etag,
          "Cache-Control": "no-transform",
          "X-Content-Type-Options": "nosniff"
        });
        response.end();
      } else {
        response.writeHead(200, {
          "Content-Type": "application/octet-stream",
          "Content-Length": page.frame.length,
          ETag: page.etag,
          "X-Etag": page.etag,
          "Cache-Control": "no-transform",
          "X-Content-Type-Options": "nosniff"
        });
        response.end(page.frame);
      }
      console.info(
        `[eink] id=${id} mode=${mode} status=${
          etagMatches(request.headers["if-none-match"], page.etag)
            ? 304
            : 200
        } cache=${page.cacheHit ? "hit" : "miss"} ` +
          `duration=${Date.now() - startedAt}ms`
      );
      return;
    }

    response.writeHead(200, {
      "Content-Type": "image/png",
      "Content-Length": page.png.length,
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff"
    });
    response.end(page.png);
    console.info(
      `[eink] id=${id} mode=${mode} status=200 ` +
        `cache=${page.cacheHit ? "hit" : "miss"} ` +
        `duration=${Date.now() - startedAt}ms`
    );
    return;
  }

  if (
    request.method === "GET" &&
    url.pathname === "/api/eink/audio"
  ) {
    const subject = parseVocabSubject(url.searchParams.get("subject"));
    const itemId = parseVocabItemId(url.searchParams.get("id"), "词条编号");
    const studentId = currentVocabStudentId();
    let item;
    try {
      item = vocabStore.getItem(studentId, itemId);
    } catch {
      throw new HttpError(404, "没有找到这个听写词条", {
        code: "AUDIO_ITEM_NOT_FOUND"
      });
    }
    if (item.subject !== subject) {
      throw new HttpError(404, "词条学科与 subject 不匹配", {
        code: "AUDIO_ITEM_SUBJECT_MISMATCH"
      });
    }
    const audioTerm = vocabStore.dictationAudioTerm(
      studentId,
      subject,
      itemId
    );
    const asset = await vocabAudioGeneration.resolveAudio({
      familyId: request.tenantContext.familyId,
      subject,
      term: audioTerm,
      format: "ogg",
      textbookId: vocabStore.getSettings(studentId).textbooks[subject] ?? null
    });
    if (!asset) {
      throw new HttpError(404, "该词条没有可用的 OGG 音频", {
        code: "AUDIO_NOT_FOUND"
      });
    }
    await serveAudioAsset(request, response, asset);
    return;
  }

  if (
    request.method === "GET" &&
    (url.pathname === "/api/eink/vocab/page" ||
      url.pathname === "/api/eink/vocab/preview")
  ) {
    response.setHeader("X-Content-Type-Options", "nosniff");
    const startedAt = Date.now();
    const subject = parseVocabSubject(url.searchParams.get("subject"));
    const index = parseEinkVocabIndex(url.searchParams.get("index"));
    const mode = parseEinkVocabMode(
      subject,
      url.searchParams.get("mode")
    );
    const view = parseEinkVocabView(url.searchParams.get("view"));
    const studentId = currentVocabStudentId();
    let vocab;
    try {
      vocab = await einkPageService.getVocabFrame({
        studentId,
        subject,
        index,
        mode,
        view
      });
    } catch (error) {
      console.info(
        `[eink-vocab] subject=${subject} mode=${mode || "default"} ` +
          `index=${index} view=${view} status=${error.status || 500} ` +
          `cache=miss duration=${Date.now() - startedAt}ms`
      );
      throw error;
    }

    if (url.pathname === "/api/eink/vocab/page") {
      const notModified = etagMatches(
        request.headers["if-none-match"],
        vocab.etag
      );
      if (notModified) {
        response.writeHead(304, {
          ETag: vocab.etag,
          "X-Etag": vocab.etag,
          "Cache-Control": "no-transform",
          "X-Content-Type-Options": "nosniff"
        });
        response.end();
      } else {
        response.writeHead(200, {
          "Content-Type": "application/octet-stream",
          "Content-Length": vocab.frame.length,
          ETag: vocab.etag,
          "X-Etag": vocab.etag,
          "Cache-Control": "no-transform",
          "X-Content-Type-Options": "nosniff"
        });
        response.end(vocab.frame);
      }
      console.info(
        `[eink-vocab] subject=${subject} mode=${mode || "default"} ` +
          `index=${index} view=${view} status=${notModified ? 304 : 200} ` +
          `cache=${vocab.cacheHit ? "hit" : "miss"} ` +
          `duration=${Date.now() - startedAt}ms`
      );
      return;
    }

    response.writeHead(200, {
      "Content-Type": "image/png",
      "Content-Length": vocab.png.length,
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff"
    });
    response.end(vocab.png);
    console.info(
      `[eink-vocab] subject=${subject} mode=${mode || "default"} ` +
        `index=${index} view=${view} status=200 preview=1 ` +
        `cache=${vocab.cacheHit ? "hit" : "miss"} ` +
        `duration=${Date.now() - startedAt}ms`
    );
    return;
  }

  if (request.method === "DELETE" && url.pathname === "/api/learning-data") {
    if (
      request.headers["x-confirm-delete"] !== "DELETE_ALL_LEARNING_DATA"
    ) {
      throw new HttpError(400, "删除学习数据需要明确确认");
    }
    const deleted = repository.deleteAllLearningData();
    await vocabAudioGeneration.deleteFamilyAudio(
      request.tenantContext.familyId
    );
    return sendJson(response, 200, deleted);
  }

  if (request.method === "GET" && url.pathname === "/api/feedback/daily") {
    const date = parseCalendarDate(url.searchParams.get("date"));
    const bounds = dayBounds(date);
    const student = repository.getStudent();
    return sendJson(
      response,
      200,
      repository.buildDailySummary({
        ...bounds,
        knowledgePoint: optionalKnowledgePoint(
          url.searchParams.get("knowledgePoint")
        ),
        at: new Date().toISOString(),
        studentId: student?.id || null
      })
    );
  }

  if (request.method === "GET" && url.pathname === "/api/feedback/weekly") {
    const endDate = parseCalendarDate(url.searchParams.get("end"));
    const startDate = new Date(endDate);
    startDate.setDate(startDate.getDate() - 6);
    const startBounds = dayBounds(startDate);
    const endBounds = dayBounds(endDate);
    const student = repository.getStudent();
    const report = repository.buildWeeklyReport({
      from: startBounds.from,
      to: endBounds.to,
      knowledgePoint: optionalKnowledgePoint(
        url.searchParams.get("knowledgePoint")
      ),
      at: new Date().toISOString(),
      studentId: student?.id || null
    });
    const learningV2 = learningService.buildWeeklyReport(
      request.tenantContext,
      {
        from: startBounds.from,
        to: endBounds.to
      }
    );
    return sendJson(
      response,
      200,
      { ...report, learningV2 }
    );
  }

  if (request.method === "GET" && url.pathname === "/api/feedback/calendar") {
    const rawMonth = String(url.searchParams.get("month") || "").trim();
    if (rawMonth && !parseMonthKey(rawMonth)) {
      throw new HttpError(400, "月份格式应为 YYYY-MM");
    }
    const month = rawMonth || shanghaiMonthKey();
    const student = repository.getStudent();
    return sendJson(
      response,
      200,
      repository.buildFeedbackCalendar({
        month,
        studentId: student?.id || null
      })
    );
  }

  if (request.method === "GET" && url.pathname === "/api/feedback/day") {
    const rawDate = String(url.searchParams.get("date") || "").trim();
    if (rawDate && !parseDateKey(rawDate)) {
      throw new HttpError(400, "日期格式应为 YYYY-MM-DD");
    }
    const date = rawDate || shanghaiDateKey();
    const student = repository.getStudent();
    return sendJson(
      response,
      200,
      repository.buildFeedbackDay({
        date,
        studentId: student?.id || null
      })
    );
  }

  if (request.method === "GET" && url.pathname === "/api/knowledge-points") {
    const student = repository.getStudent();
    return sendJson(
      response,
      200,
      student?.textbook
        ? repository.getCurriculumKnowledgeSummary(
            student.textbook.id,
            student.id
          )
        : repository.getKnowledgeSummary()
    );
  }

  if (request.method === "GET" && url.pathname === "/api/knowledge-base") {
    const student = repository.getStudent();
    if (student?.textbook) {
      return sendJson(
        response,
        200,
        repository.getCurriculumKnowledgeBaseData(student.textbook.id)
      );
    }
    return sendJson(response, 200, {
      stats: repository.getKnowledgeBaseStats(),
      cards: repository.getKnowledgeCards()
    });
  }

  if (
    request.method === "GET" &&
    url.pathname === "/api/knowledge-base/search"
  ) {
    const query = optionalText(url.searchParams.get("q"), 500);
    if (!query) {
      throw new HttpError(400, "请输入要检索的内容");
    }
    const limit = Math.max(
      1,
      Math.min(5, Number(url.searchParams.get("limit") || 3))
    );
    const student = repository.getStudent();
    return sendJson(
      response,
      200,
      repository.searchKnowledge({
        query,
        limit,
        textbookId: student?.textbook?.id || null
      })
    );
  }

  const knowledgeCardMatch = url.pathname.match(
    /^\/api\/knowledge-base\/([A-Za-z0-9-]+|\d+)$/
  );
  if (knowledgeCardMatch && request.method === "GET") {
    const student = repository.getStudent();
    const card = student?.textbook
      ? repository
          .getCurriculumKnowledgeCards(student.textbook.id)
          .find(
            (item) =>
              String(item.id) === knowledgeCardMatch[1] ||
              item.slug === knowledgeCardMatch[1] ||
              item.name === knowledgeCardMatch[1]
          ) || null
      : repository.getKnowledgeCard(knowledgeCardMatch[1]);
    if (!card) throw new HttpError(404, "没有找到这张知识卡片");
    return sendJson(response, 200, card);
  }

  if (request.method === "GET" && url.pathname === "/api/mistakes") {
    const subject = parseQuestionSubject(url.searchParams.get("subject"));
    return sendJson(
      response,
      200,
      repository.listMistakes({
        status: url.searchParams.get("status") || "all",
        subject
      })
    );
  }

  if (request.method === "POST" && url.pathname === "/api/mistakes") {
    const body = await readJson(request);
    const subject = parseQuestionSubject(body.subject);
    const questionType = parseQuestionType(subject, body.questionType);
    const calculationLayout = parseCalculationLayout(
      questionType,
      body.calculationLayout
    );
    const parts = parseMistakeParts(body.parts);
    const attachmentIds = parseAttachmentIds(body.attachmentIds);
    const question = optionalText(body.question, 3000);
    if (!question && !attachmentIds.length) {
      throw new HttpError(400, "请填写题目或添加题目图片");
    }
    const correctAnswer = Object.hasOwn(body, "correctAnswer")
      ? requireText(body.correctAnswer, "正确答案", 1000)
      : parts?.[0]?.acceptedAnswers?.[0];
    if (!correctAnswer) {
      throw new HttpError(400, "请填写正确答案或小问答案");
    }
    const input = {
      subject,
      questionType,
      calculationLayout,
      question,
      studentAnswer: optionalText(body.studentAnswer),
      correctAnswer,
      analysis: optionalText(body.analysis),
      solutionSteps:
        body.solutionSteps === undefined
          ? []
          : parseSolutionSteps(body.solutionSteps),
      knowledgePoint: optionalText(body.knowledgePoint, 100),
      errorType: optionalText(body.errorType, 100),
      attachmentIds,
      ...(parts ? { parts } : {})
    };
    input.confirmedDiagnosis = parseConfirmedDiagnosis(body.diagnosis);
    if (input.confirmedDiagnosis) {
      if (!input.confirmedDiagnosis.contextHash) {
        throw new HttpError(409, "诊断缺少题目绑定信息，请重新诊断");
      }
      if (
        input.confirmedDiagnosis.contextHash !==
        diagnosisContextHash(input)
      ) {
        throw new HttpError(409, "题目或答案已变化，请重新诊断后再保存");
      }
    }
    const created = repository.createMistake(input);
    return sendJson(response, 201, {
      ...created,
      reviewSessionId: issueReviewSession(created.id)
    });
  }

  if (request.method === "POST" && url.pathname === "/api/diagnose") {
    const body = await readJson(request);
    const question = optionalText(body.question);
    if (!question) {
      throw new HttpError(400, "请填写题目");
    }
    const diagnosisParts = (
      parseMistakeParts(body.parts, { requireAnswers: false }) || []
    ).map((part, index) => ({
      ...part,
      partNo: index + 1
    }));
    const diagnosisInput = {
      question,
      studentAnswer: optionalText(body.studentAnswer),
      correctAnswer: optionalText(body.correctAnswer),
      analysis: optionalText(body.analysis),
      knowledgePoint: optionalText(body.knowledgePoint, 100),
      errorType: optionalText(body.errorType, 100),
      parts: diagnosisParts
    };
    const diagnosis = await diagnosisAgent.diagnose(diagnosisInput);
    return sendJson(response, 200, {
      ...diagnosis,
      contextHash: diagnosisContextHash(diagnosisInput)
    });
  }

  if (request.method === "GET" && url.pathname === "/api/review/next") {
    const subject = parseQuestionSubject(url.searchParams.get("subject"));
    const next = repository.getNextReview({ subject });
    if (!next) return sendJson(response, 200, null);
    const review = repository.getMistake(next.id, {
      includeSolution: false
    });
    return sendJson(response, 200, {
      ...review,
      reviewSessionId: issueReviewSession(next.id)
    });
  }

  if (request.method === "GET" && url.pathname === "/api/review/queue") {
    const subject = parseQuestionSubject(url.searchParams.get("subject"));
    const limit = Math.max(
      1,
      Math.min(20, Number(url.searchParams.get("limit") || 5))
    );
    const items = repository.listDueReviews({ limit, subject });
    return sendJson(response, 200, { items, count: items.length });
  }

  if (request.method === "GET" && url.pathname === "/api/vocab/items") {
    const studentId = currentVocabStudentId();
    const subjectParam = url.searchParams.get("subject");
    const statusParam = url.searchParams.get("status");
    const scopeParam = url.searchParams.get("scope");
    const includeUnstartedParam = url.searchParams.get("includeUnstarted");
    const learnedParam = url.searchParams.get("learned");
    const dueParam = url.searchParams.get("due");
    if (
      includeUnstartedParam !== null &&
      includeUnstartedParam !== "true" &&
      includeUnstartedParam !== "false"
    ) {
      throw new HttpError(400, "includeUnstarted 必须是布尔值");
    }
    const includeUnstarted = includeUnstartedParam === "true";
    if (
      learnedParam !== null &&
      learnedParam !== "true" &&
      learnedParam !== "false"
    ) {
      throw new HttpError(400, "learned 必须是布尔值");
    }
    const learned = learnedParam === "true";
    if (
      dueParam !== null &&
      dueParam !== "true" &&
      dueParam !== "false"
    ) {
      throw new HttpError(400, "due 必须是布尔值");
    }
    const due = dueParam === "true";
    const paginate =
      includeUnstarted ||
      learned ||
      url.searchParams.has("page") ||
      url.searchParams.has("pageSize");
    const page = parseVocabPageNumber(url.searchParams.get("page"));
    const pageSize = parseVocabPageSize(url.searchParams.get("pageSize"));
    if (scopeParam && scopeParam !== "textbook") {
      throw new HttpError(400, "scope 只支持 textbook");
    }
    if (scopeParam === "textbook" && !subjectParam) {
      throw new HttpError(400, "按教材过滤时必须指定学科");
    }
    const items = vocabStore.listItems({
      studentId,
      subject: subjectParam ? parseVocabSubject(subjectParam) : null,
      status:
        statusParam && statusParam !== "all"
          ? parseVocabStatus(statusParam)
          : null,
      scope: scopeParam,
      includeUnstarted,
      learned,
      due,
      todayKey: toDateKey(new Date()),
      paginate,
      page,
      pageSize
    });
    if (!Array.isArray(items)) {
      return sendJson(response, 200, {
        ...items,
        count: items.items.length
      });
    }
    return sendJson(response, 200, { items, count: items.length });
  }

  if (request.method === "POST" && url.pathname === "/api/vocab/items") {
    const body = await readJson(request);
    const studentId = currentVocabStudentId();
    const subject = parseVocabSubject(body.subject);
    const hasTermRef = body.termId !== undefined && body.termId !== null;
    if (hasTermRef) {
      if (
        Array.isArray(body.entries) ||
        (typeof body.text === "string" && body.text.trim()) ||
        body.term !== undefined ||
        body.word !== undefined
      ) {
        throw new HttpError(400, "termId 录入不能与词条内容同时提供");
      }
      const termId = parseVocabItemId(body.termId, "词条编号");
      vocabStore.requireTerm(subject, termId);
      const occurrenceId = parseVocabOptionalId(body.sourceOccurrenceId);
      if (occurrenceId) {
        vocabStore.requireSourceOccurrence(subject, occurrenceId, termId);
      }
      const dueAt =
        body.dueAt === undefined || body.dueAt === null
          ? null
          : parseVocabDueAt(body.dueAt);
      const result = vocabStore.createItem({
        studentId,
        subject,
        termId,
        sourceOccurrenceId: occurrenceId,
        dueAt
      });
      return sendJson(response, 201, {
        created: result.created ? 1 : 0,
        existing: result.created ? 0 : 1,
        items: [result.item]
      });
    }
    let rawEntries = [];
    if (Array.isArray(body.entries)) {
      rawEntries = body.entries;
    } else if (typeof body.text === "string" && body.text.trim()) {
      rawEntries = parseVocabPastedText(subject, body.text);
    } else if (body.term !== undefined || body.word !== undefined) {
      rawEntries = [body];
    }
    if (!rawEntries.length) {
      throw new HttpError(400, "请提供要录入的词条");
    }

    const defaultListType = parseVocabListType(subject, body.listType);
    const defaultUnitId = parseVocabOptionalId(body.unitId);
    const defaultLessonId = parseVocabOptionalId(body.lessonId);
    const defaultDueAt =
      body.dueAt === undefined || body.dueAt === null
        ? null
        : parseVocabDueAt(body.dueAt);
    const unitCache = new Map();
    const lessonCache = new Map();
    const items = [];
    let created = 0;
    let existing = 0;

    const importEntry = (raw, index) => {
      const entry = parseVocabEntry(subject, raw);
      let unitId =
        entry.unitId === null ? defaultUnitId : entry.unitId;
      let lessonId =
        entry.lessonId === null ? defaultLessonId : entry.lessonId;
      let textbookId = null;

      if (lessonId) {
        let lesson = lessonCache.get(lessonId);
        if (!lesson) {
          lesson = vocabStore.requireLesson(subject, lessonId, unitId);
          lessonCache.set(lessonId, lesson);
        }
        unitId = lesson.unit_id;
        textbookId = lesson.textbook_id;
      } else if (unitId) {
        let unit = unitCache.get(unitId);
        if (!unit) {
          unit = vocabStore.requireUnit(subject, unitId);
          unitCache.set(unitId, unit);
        }
        textbookId = unit.textbook_id;
      }

      const listType = entry.listType || defaultListType;
      const position = entry.position ?? index + 1;
      let termId;
      let occurrenceId = null;
      if (subject === "chinese") {
        termId = vocabStore.findOrCreateZhTerm({
          word: entry.term,
          kind: entry.kind,
          pinyin: entry.pinyin,
          meaning: entry.meaning
        });
        if (unitId) {
          occurrenceId = vocabStore.upsertZhOccurrence({
            termId,
            textbookId,
            unitId,
            lessonId,
            listType,
            pinyinInBook: entry.pinyinInBook || entry.pinyin,
            position,
            dictationWord: entry.dictationWord,
            dictationPinyin: entry.dictationPinyin
          });
        }
      } else {
        termId = vocabStore.findOrCreateEnTerm({
          term: entry.term,
          phonetic: entry.phonetic,
          pos: entry.pos,
          meaning: entry.meaning
        });
        if (unitId) {
          occurrenceId = vocabStore.upsertEnOccurrence({
            termId,
            textbookId,
            unitId,
            lessonId,
            listType,
            position,
            meaning: entry.meaning,
            phonetic: entry.phonetic,
            pos: entry.pos,
            exampleEn: entry.exampleEn,
            exampleZh: entry.exampleZh
          });
        }
      }

      const result = vocabStore.createItem({
        studentId,
        subject,
        termId,
        sourceOccurrenceId: occurrenceId,
        dueAt: entry.dueAt || defaultDueAt
      });
      if (result.created) created += 1;
      else existing += 1;
      items.push(result.item);
    };

    repository.db.exec("BEGIN IMMEDIATE");
    try {
      rawEntries.forEach(importEntry);
      repository.db.exec("COMMIT");
    } catch (error) {
      repository.db.exec("ROLLBACK");
      throw error;
    }

    return sendJson(response, 201, { created, existing, items });
  }

  const vocabItemMatch = url.pathname.match(/^\/api\/vocab\/items\/(\d+)$/);
  if (vocabItemMatch && request.method === "PATCH") {
    const body = await readJson(request);
    const studentId = currentVocabStudentId();
    const hasStatus = Object.hasOwn(body, "status");
    const hasDueAt = Object.hasOwn(body, "dueAt");
    if (!hasStatus && !hasDueAt) {
      throw new HttpError(400, "请提供 status 或 dueAt");
    }
    const patch = {
      studentId,
      itemId: parseVocabItemId(vocabItemMatch[1])
    };
    if (hasStatus) patch.status = parseVocabStatus(body.status);
    if (hasDueAt) {
      patch.dueAt = body.dueAt === null ? null : parseVocabDueAt(body.dueAt);
    }
    return sendJson(response, 200, vocabStore.updateItem(patch));
  }

  if (vocabItemMatch && request.method === "DELETE") {
    const studentId = currentVocabStudentId();
    vocabStore.deleteItem(studentId, parseVocabItemId(vocabItemMatch[1]));
    return sendJson(response, 200, { deleted: true });
  }

  if (request.method === "GET" && url.pathname === "/api/vocab/catalog") {
    const studentId = currentVocabStudentId();
    const subject = parseVocabSubject(url.searchParams.get("subject"));
    return sendJson(response, 200, vocabStore.catalog({ studentId, subject }));
  }

  if (request.method === "GET" && url.pathname === "/api/vocab/textbooks") {
    const studentId = currentVocabStudentId();
    const subject = parseVocabSubject(url.searchParams.get("subject"));
    return sendJson(
      response,
      200,
      vocabStore.listTextbooks({ studentId, subject })
    );
  }

  if (request.method === "POST" && url.pathname === "/api/vocab/textbooks") {
    const body = await readJson(request);
    const subject =
      body.subject === undefined || body.subject === null
        ? "english"
        : parseVocabSubject(body.subject);
    if (subject !== "english") {
      throw new HttpError(400, "本期只支持新建英语词书");
    }
    const wordbook = vocabStore.createEnglishWordbook({
      name: requireText(body.name, "词书名称", 80),
      grade: parseVocabOptionalGrade(body.grade),
      semester: parseVocabOptionalSemester(body.semester)
    });
    return sendJson(response, 201, wordbook);
  }

  const vocabTextbookMatch = url.pathname.match(
    /^\/api\/vocab\/textbooks\/(\d+)$/
  );
  if (vocabTextbookMatch && request.method === "PATCH") {
    const body = await readJson(request);
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      throw new HttpError(400, "请求内容格式无效");
    }
    const patch = {
      textbookId: parseVocabItemId(vocabTextbookMatch[1], "词书编号")
    };
    if (Object.hasOwn(body, "name")) {
      if (typeof body.name !== "string") {
        throw new HttpError(400, "词书名称必须是字符串");
      }
      patch.name = requireText(body.name, "词书名称", 80);
    }
    if (Object.hasOwn(body, "grade")) {
      if (body.grade !== null && !Number.isInteger(body.grade)) {
        throw new HttpError(400, "年级必须是 1～12 的整数或 null");
      }
      patch.grade = parseVocabOptionalGrade(body.grade);
    }
    if (Object.hasOwn(body, "semester")) {
      if (body.semester !== null && typeof body.semester !== "string") {
        throw new HttpError(400, "学期只能是 full、upper、lower 或 null");
      }
      patch.semester = parseVocabOptionalSemester(body.semester);
    }
    if (
      !Object.hasOwn(patch, "name") &&
      !Object.hasOwn(patch, "grade") &&
      !Object.hasOwn(patch, "semester")
    ) {
      throw new HttpError(400, "请提供要修改的词书字段");
    }
    return sendJson(response, 200, vocabStore.updateEnglishWordbook(patch));
  }

  if (vocabTextbookMatch && request.method === "DELETE") {
    const confirmation = firstHeaderValue(
      request.headers["x-confirm-delete"]
    );
    if (confirmation !== "DELETE_VOCAB_WORDBOOK") {
      throw new HttpError(400, "删除词书需要明确的二次确认");
    }
    const textbookId = parseVocabItemId(
      vocabTextbookMatch[1],
      "词书编号"
    );
    await vocabAudioGeneration.deleteBookAudio(textbookId);
    return sendJson(
      response,
      200,
      vocabStore.deleteEnglishWordbook(textbookId)
    );
  }

  const vocabTextbookImportMatch = url.pathname.match(
    /^\/api\/vocab\/textbooks\/(\d+)\/import$/
  );
  if (vocabTextbookImportMatch && request.method === "POST") {
    const body = await readJson(request, 10_000_000);
    const textbookId = parseVocabItemId(
      vocabTextbookImportMatch[1],
      "词书编号"
    );
    const book = vocabStore.requireTextbook("english", textbookId);
    const text = requireText(body.text, "导入表格", 8_000_000);
    let rows;
    try {
      rows = parseVocabTable(text);
    } catch (error) {
      throw new HttpError(400, error.message);
    }
    if (!rows.length) {
      throw new HttpError(400, "表格没有可导入的数据行");
    }
    if (rows.length > 10000) {
      throw new HttpError(400, "单次最多导入 10000 行");
    }
    let unit;
    if (body.unitId !== undefined && body.unitId !== null && body.unitId !== "") {
      unit = vocabStore.requireUnit(
        "english",
        parseVocabItemId(body.unitId, "单元编号")
      );
      if (unit.textbook_id !== book.id) {
        throw new HttpError(400, "所选单元不属于该词书");
      }
    } else {
      unit = vocabStore.ensureTextbookUnit({ textbookId: book.id });
    }
    const forcedListType =
      body.listType === undefined || body.listType === null
        ? null
        : parseVocabListType("english", body.listType);
    const studentId = currentVocabStudentId();
    const seen = new Set();
    const resultRows = [];
    let imported = 0;
    let skipped = 0;
    let failed = 0;
    let position = 0;
    repository.db.exec("BEGIN IMMEDIATE");
    try {
      for (const row of rows) {
        repository.db.exec("SAVEPOINT vocab_import_row");
        try {
          const word = requireText(row.word, "单词", 50);
          const key = word.toLowerCase();
          if (seen.has(key)) {
            repository.db.exec("RELEASE vocab_import_row");
            skipped += 1;
            resultRows.push({
              line: row.line,
              status: "skipped",
              word,
              reason: "同一次导入中单词重复"
            });
            continue;
          }
          seen.add(key);
          const listType =
            forcedListType || (/\s/.test(word) ? "短语" : "单词");
          const termId = vocabStore.findOrCreateEnTerm({
            term: word,
            phonetic: optionalText(row.phonetic, 100),
            pos: optionalText(row.pos, 20),
            meaning: optionalText(row.meaning, 200),
            exampleEn: optionalText(row.exampleEn, 500),
            exampleZh: optionalText(row.exampleZh, 500)
          });
          const existingOccurrence = vocabStore.findEnOccurrence({
            termId,
            textbookId: book.id,
            unitId: unit.id,
            lessonId: null,
            listType
          });
          if (existingOccurrence) {
            repository.db.exec("RELEASE vocab_import_row");
            skipped += 1;
            resultRows.push({
              line: row.line,
              status: "skipped",
              word,
              reason: "该词书已有这个单词"
            });
            continue;
          }
          const nextPosition = position + 1;
          const occurrenceId = vocabStore.upsertEnOccurrence({
            termId,
            textbookId: book.id,
            unitId: unit.id,
            lessonId: null,
            listType,
            position: nextPosition,
            meaning: optionalText(row.meaning, 200),
            phonetic: optionalText(row.phonetic, 100),
            pos: optionalText(row.pos, 20),
            exampleEn: optionalText(row.exampleEn, 500),
            exampleZh: optionalText(row.exampleZh, 500)
          });
          vocabStore.createItem({
            studentId,
            subject: "english",
            termId,
            sourceOccurrenceId: occurrenceId
          });
          position = nextPosition;
          repository.db.exec("RELEASE vocab_import_row");
          imported += 1;
          resultRows.push({ line: row.line, status: "imported", word });
        } catch (error) {
          repository.db.exec("ROLLBACK TO vocab_import_row");
          repository.db.exec("RELEASE vocab_import_row");
          failed += 1;
          resultRows.push({
            line: row.line,
            status: "failed",
            word: String(row.word || "").trim(),
            reason: error instanceof HttpError ? error.message : "该行导入失败"
          });
        }
      }
      repository.db.exec("COMMIT");
    } catch (error) {
      repository.db.exec("ROLLBACK");
      throw error;
    }
    return sendJson(response, 200, {
      textbookId: book.id,
      textbookName: book.name,
      unitId: unit.id,
      unitName: unit.name,
      imported,
      skipped,
      failed,
      total: rows.length,
      rows: resultRows
    });
  }

  const vocabAudioSummaryMatch = url.pathname.match(
    /^\/api\/vocab\/textbooks\/(\d+)\/audio-summary$/
  );
  if (vocabAudioSummaryMatch && request.method === "GET") {
    const context = requireParentSessionContext(request);
    return sendJson(
      response,
      200,
      vocabAudioGeneration.summary({
        familyId: context.familyId,
        textbookId: parseVocabItemId(
          vocabAudioSummaryMatch[1],
          "词书编号"
        )
      })
    );
  }

  const vocabAudioJobsMatch = url.pathname.match(
    /^\/api\/vocab\/textbooks\/(\d+)\/audio-jobs$/
  );
  if (vocabAudioJobsMatch && request.method === "POST") {
    const context = requireParentSessionContext(request);
    const body = await readJson(request);
    const job = vocabAudioGeneration.startJob({
      familyId: context.familyId,
      textbookId: parseVocabItemId(
        vocabAudioJobsMatch[1],
        "词书编号"
      ),
      mode: body.mode
    });
    return sendJson(response, job.reused ? 200 : 202, job);
  }

  const vocabAudioJobMatch = url.pathname.match(
    /^\/api\/vocab\/textbooks\/(\d+)\/audio-jobs\/([A-Za-z0-9_-]+)$/
  );
  if (vocabAudioJobMatch && request.method === "GET") {
    const context = requireParentSessionContext(request);
    return sendJson(
      response,
      200,
      vocabAudioGeneration.getJobForBook({
        familyId: context.familyId,
        textbookId: parseVocabItemId(
          vocabAudioJobMatch[1],
          "词书编号"
        ),
        jobId: vocabAudioJobMatch[2]
      })
    );
  }

  if (request.method === "GET" && url.pathname === "/api/vocab/audio") {
    const context = requireParentSessionContext(request);
    const subject = parseVocabSubject(url.searchParams.get("subject"));
    const term = requireText(
      url.searchParams.get("term"),
      "听写词条",
      100
    );
    const textbookId = parseVocabOptionalId(
      url.searchParams.get("textbookId")
    );
    const format = String(
      url.searchParams.get("format") || "mp3"
    )
      .trim()
      .toLowerCase();
    if (!["mp3", "ogg"].includes(format)) {
      throw new HttpError(400, "format 只能是 mp3 或 ogg");
    }
    const asset = await vocabAudioGeneration.resolveAudio({
      familyId: context.familyId,
      subject,
      term,
      format,
      textbookId
    });
    if (!asset) {
      throw new HttpError(404, "该听写音频暂不可用", {
        code: "AUDIO_NOT_FOUND"
      });
    }
    await serveAudioAsset(request, response, {
      ...asset,
      cacheControl: "private, no-store, no-transform"
    });
    return;
  }

  if (request.method === "GET" && url.pathname === "/api/vocab/occurrences") {
    const studentId = currentVocabStudentId();
    const textbookId = parseVocabOptionalId(url.searchParams.get("textbookId"));
    if (textbookId) {
      const page = parseVocabPageNumber(url.searchParams.get("page"));
      const pageSize = parseVocabPageSize(url.searchParams.get("pageSize"));
      const query = parseVocabSearchQuery(url.searchParams.get("query"));
      return sendJson(
        response,
        200,
        vocabStore.listTextbookOccurrencesPage({
          studentId,
          textbookId,
          page,
          pageSize,
          query
        })
      );
    }
    const subject = parseVocabSubject(url.searchParams.get("subject"));
    const unitId = parseVocabOptionalId(url.searchParams.get("unitId"));
    const lessonId = parseVocabOptionalId(url.searchParams.get("lessonId"));
    if (!unitId && !lessonId) {
      throw new HttpError(400, "请提供 unitId 或 lessonId");
    }
    if (lessonId) {
      vocabStore.requireLesson(subject, lessonId, unitId);
    } else {
      vocabStore.requireUnit(subject, unitId);
    }
    return sendJson(
      response,
      200,
      vocabStore.listOccurrences({ studentId, subject, unitId, lessonId })
    );
  }

  const vocabOccurrenceMatch = url.pathname.match(
    /^\/api\/vocab\/occurrences\/(\d+)$/
  );
  if (vocabOccurrenceMatch && request.method === "PATCH") {
    const body = await readJson(request);
    const studentId = currentVocabStudentId();
    const subject = parseVocabSubject(body.subject);
    const patch = {
      studentId,
      subject,
      occurrenceId: parseVocabItemId(vocabOccurrenceMatch[1], "词条编号")
    };
    let hasField = false;
    if (Object.hasOwn(body, "word")) {
      patch.word = requireText(body.word, "词条", 50);
      hasField = true;
    }
    if (Object.hasOwn(body, "pinyin")) {
      patch.pinyin = optionalText(body.pinyin, 100);
      hasField = true;
    }
    if (Object.hasOwn(body, "phonetic")) {
      patch.phonetic = optionalText(body.phonetic, 100);
      hasField = true;
    }
    if (Object.hasOwn(body, "meaning")) {
      patch.meaning = optionalText(body.meaning, 200);
      hasField = true;
    }
    if (subject === "english" && Object.hasOwn(body, "pos")) {
      patch.pos = optionalText(body.pos, 20);
      hasField = true;
    }
    if (subject === "english" && Object.hasOwn(body, "exampleEn")) {
      patch.exampleEn = optionalText(body.exampleEn, 500);
      hasField = true;
    }
    if (subject === "english" && Object.hasOwn(body, "exampleZh")) {
      patch.exampleZh = optionalText(body.exampleZh, 500);
      hasField = true;
    }
    if (Object.hasOwn(body, "promoteMainMeaning")) {
      if (typeof body.promoteMainMeaning !== "boolean") {
        throw new HttpError(400, "promoteMainMeaning 必须是布尔值");
      }
      if (body.promoteMainMeaning) {
        patch.promoteMainMeaning = true;
        hasField = true;
      }
    }
    if (Object.hasOwn(body, "listType")) {
      patch.listType = parseVocabListType(subject, body.listType);
      hasField = true;
    }
    if (
      subject === "chinese" &&
      (Object.hasOwn(body, "dictationWord") ||
        Object.hasOwn(body, "dictationPinyin"))
    ) {
      if (Object.hasOwn(body, "dictationWord")) {
        patch.dictationWord = optionalText(body.dictationWord, 20) || "";
      }
      if (Object.hasOwn(body, "dictationPinyin")) {
        patch.dictationPinyin = optionalText(body.dictationPinyin, 100) || "";
      }
      hasField = true;
    }
    if (!hasField) {
      throw new HttpError(400, "请提供要修改的字段");
    }
    return sendJson(response, 200, vocabStore.updateOccurrence(patch));
  }

  if (vocabOccurrenceMatch && request.method === "DELETE") {
    const subject = parseVocabSubject(url.searchParams.get("subject"));
    return sendJson(
      response,
      200,
      vocabStore.deleteOccurrence({
        subject,
        occurrenceId: parseVocabItemId(vocabOccurrenceMatch[1], "词条编号")
      })
    );
  }

  if (request.method === "GET" && url.pathname === "/api/vocab/review/today") {
    const studentId = currentVocabStudentId();
    const dateParam = url.searchParams.get("date");
    const subjectParam = url.searchParams.get("subject");
    const subject = subjectParam ? parseVocabSubject(subjectParam) : null;
    const todayKey = dateParam
      ? parseVocabDueAt(dateParam)
      : toDateKey(new Date());
    return sendJson(
      response,
      200,
      vocabStore.reviewToday({ studentId, todayKey, subject })
    );
  }

  if (request.method === "POST" && url.pathname === "/api/vocab/reviews") {
    const body = await readJson(request);
    const studentId = currentVocabStudentId();
    if (!Array.isArray(body.reviews) || !body.reviews.length) {
      throw new HttpError(400, "请提供要提交的复习结果");
    }
    if (body.reviews.length > 200) {
      throw new HttpError(400, "单次提交不能超过 200 条");
    }
    const reviews = body.reviews.map((raw) => {
      if (!raw || typeof raw !== "object") {
        throw new HttpError(400, "复习结果格式无效");
      }
      const result = String(raw.result ?? "");
      if (result !== "correct" && result !== "incorrect") {
        throw new HttpError(400, "result 只能是 correct 或 incorrect");
      }
      const surface = String(raw.surface ?? "web");
      if (surface !== "web" && surface !== "eink") {
        throw new HttpError(400, "surface 只能是 web 或 eink");
      }
      return {
        itemId: parseVocabItemId(raw.itemId),
        result,
        surface
      };
    });
    return sendJson(
      response,
      200,
      learningService.submitLegacyVocabReviews(
        request.tenantContext,
        { studentId, reviews }
      )
    );
  }

  if (request.method === "GET" && url.pathname === "/api/vocab/settings") {
    return sendJson(
      response,
      200,
      vocabStore.getSettings(currentVocabStudentId())
    );
  }

  if (request.method === "PUT" && url.pathname === "/api/vocab/settings") {
    const body = await readJson(request);
    const studentId = currentVocabStudentId();
    const hasLimit = Object.hasOwn(body, "dailyLimit");
    const hasMode = Object.hasOwn(body, "englishMode");
    const hasEnglishAutoWait = Object.hasOwn(
      body,
      "englishAutoWaitSeconds"
    );
    const hasChineseAutoWait = Object.hasOwn(
      body,
      "chineseAutoWaitSeconds"
    );
    const hasZhTextbook = Object.hasOwn(body, "chineseTextbookId");
    const hasEnTextbook = Object.hasOwn(body, "englishTextbookId");
    if (
      !hasLimit &&
      !hasMode &&
      !hasEnglishAutoWait &&
      !hasChineseAutoWait &&
      !hasZhTextbook &&
      !hasEnTextbook
    ) {
      throw new HttpError(
        400,
        "请提供 dailyLimit、englishMode、englishAutoWaitSeconds、chineseAutoWaitSeconds 或教材选择"
      );
    }
    const patch = {};
    if (hasLimit) patch.dailyLimit = parseVocabDailyLimit(body.dailyLimit);
    if (hasMode) patch.englishMode = parseVocabEnglishMode(body.englishMode);
    if (hasEnglishAutoWait) {
      patch.englishAutoWaitSeconds = parseVocabEnglishAutoWaitSeconds(
        body.englishAutoWaitSeconds
      );
    }
    if (hasChineseAutoWait) {
      patch.chineseAutoWaitSeconds = parseVocabChineseAutoWaitSeconds(
        body.chineseAutoWaitSeconds
      );
    }
    if (hasZhTextbook) {
      patch.chineseTextbookId =
        body.chineseTextbookId === null
          ? null
          : parseVocabItemId(body.chineseTextbookId, "语文教材编号");
    }
    if (hasEnTextbook) {
      patch.englishTextbookId =
        body.englishTextbookId === null
          ? null
          : parseVocabItemId(body.englishTextbookId, "英语教材编号");
    }
    return sendJson(response, 200, vocabStore.updateSettings(studentId, patch));
  }

  if (
    request.method === "GET" &&
    url.pathname === "/api/vocab/training-plan"
  ) {
    const subjectParam = url.searchParams.get("subject");
    const subject = subjectParam ? parseVocabSubject(subjectParam) : "english";
    const textbookId = parseVocabItemId(
      url.searchParams.get("textbookId"),
      "词书编号"
    );
    return sendJson(
      response,
      200,
      vocabStore.getTrainingPlan({
        studentId: currentVocabStudentId(),
        subject,
        textbookId
      })
    );
  }

  if (
    request.method === "PUT" &&
    url.pathname === "/api/vocab/training-plan"
  ) {
    const body = await readJson(request);
    const subject =
      body.subject === undefined || body.subject === null
        ? "english"
        : parseVocabSubject(body.subject);
    const hasDurationInput = body.durationDays !== undefined;
    const hasDailyNewCountInput = body.dailyNewCount !== undefined;
    if (hasDurationInput === hasDailyNewCountInput) {
      throw new HttpError(
        400,
        "durationDays 和 dailyNewCount 必须且只能提供一个"
      );
    }
    return sendJson(
      response,
      200,
      vocabStore.saveTrainingPlan({
        studentId: currentVocabStudentId(),
        subject,
        textbookId: parseVocabItemId(body.textbookId, "词书编号"),
        ...(hasDurationInput
          ? {
              durationDays: parseVocabTrainingDuration(body.durationDays)
            }
          : {
              dailyNewCount: parseVocabTrainingDailyCount(
                body.dailyNewCount
              )
            })
      })
    );
  }

  if (request.method === "GET" && url.pathname === "/api/vocab/dictation") {
    const studentId = currentVocabStudentId();
    const subject = parseVocabSubject(url.searchParams.get("subject"));
    const unitId = parseVocabOptionalId(url.searchParams.get("unitId"));
    const lessonId = parseVocabOptionalId(url.searchParams.get("lessonId"));
    const scopeParam = url.searchParams.get("scope");
    if (scopeParam && !["review", "new"].includes(scopeParam)) {
      throw new HttpError(400, "scope 只支持 review 或 new");
    }
    const statusParam = url.searchParams.get("status");
    const status = statusParam ? parseVocabStatus(statusParam) : null;
    if (scopeParam === "new" && statusParam) {
      throw new HttpError(400, "scope=new 不支持 status");
    }
    const modeParam = url.searchParams.get("mode");
    const mode = modeParam ? parseVocabEnglishMode(modeParam) : null;
    if (lessonId) {
      vocabStore.requireLesson(subject, lessonId, unitId);
    } else if (unitId) {
      vocabStore.requireUnit(subject, unitId);
    }
    return sendJson(
      response,
      200,
      vocabStore.dictation({
        studentId,
        subject,
        mode,
        unitId,
        lessonId,
        scope: scopeParam,
        status,
        todayKey: toDateKey(new Date())
      })
    );
  }

  if (request.method === "POST" && url.pathname === "/api/demo") {
    return sendJson(response, 200, repository.addDemoData());
  }

  const mistakeMatch = url.pathname.match(/^\/api\/mistakes\/(\d+)$/);
  if (mistakeMatch && request.method === "GET") {
    const mistake = repository.getMistake(parseId(mistakeMatch[1]), {
      includeSolution: false
    });
    if (!mistake) throw new HttpError(404, "没有找到这道错题");
    return sendJson(response, 200, mistake);
  }

  const evidenceMatch = url.pathname.match(
    /^\/api\/mistakes\/(\d+)\/evidence$/
  );
  if (evidenceMatch && request.method === "GET") {
    const mistakeId = parseId(evidenceMatch[1]);
    const mistake = repository.getMistake(mistakeId, {
      includeSolution: false
    });
    if (!mistake) throw new HttpError(404, "没有找到这道错题");
    return sendJson(response, 200, {
      mistakeId,
      currentStatus: mistake.status,
      schedule: repository.getActiveReviewSchedule(mistakeId),
      evidence: repository.getMasteryEvidence(mistakeId)
    });
  }

  const editSessionMatch = url.pathname.match(
    /^\/api\/mistakes\/(\d+)\/edit-session$/
  );
  if (editSessionMatch && request.method === "POST") {
    const body = await readJson(request);
    if (body.confirmed !== true) {
      throw new HttpError(400, "请先确认进入题目修正流程");
    }
    const mistakeId = parseId(editSessionMatch[1]);
    const mistake = repository.getMistake(mistakeId, {
      includeSolution: false
    });
    if (!mistake) throw new HttpError(404, "没有找到这道错题");
    const context =
      body.context === "review" ? "review" : "mistake-library";
    if (context === "review" && mistake.attemptCount < 1) {
      throw new HttpError(409, "请先完成本次作答，再查看答案并修正题目");
    }
    if (context === "review") {
      const reviewSession = getReviewSession(
        body.reviewSessionId,
        mistakeId
      );
      if (!reviewSession?.answered) {
        throw new HttpError(409, "请先完成本次作答，再查看答案并修正题目");
      }
    }
    return sendJson(
      response,
      200,
      issueEditSession(mistakeId, context)
    );
  }

  const editMatch = url.pathname.match(/^\/api\/mistakes\/(\d+)\/edit$/);
  if (editMatch && request.method === "GET") {
    const mistakeId = parseId(editMatch[1]);
    const token = request.headers["x-edit-session"];
    if (!token || !consumeEditSession(token, mistakeId)) {
      throw new HttpError(
        403,
        "题目修正会话无效或已过期，请重新进入修正流程"
      );
    }
    const mistake = repository.getMistake(mistakeId, {
      includeSolution: true
    });
    if (!mistake) throw new HttpError(404, "没有找到这道错题");
    return sendJson(response, 200, mistake);
  }

  const updateMistakeMatch = url.pathname.match(
    /^\/api\/mistakes\/(\d+)\/update$/
  );
  if (updateMistakeMatch && request.method === "POST") {
    return handleMistakeUpdate(
      request,
      response,
      parseId(updateMistakeMatch[1])
    );
  }

  if (mistakeMatch && request.method === "PATCH") {
    return handleMistakeUpdate(request, response, parseId(mistakeMatch[1]));
  }

  if (mistakeMatch && request.method === "DELETE") {
    const deleted = repository.deleteMistake(parseId(mistakeMatch[1]));
    if (!deleted) throw new HttpError(404, "没有找到这道错题");
    return sendJson(response, 200, { deleted: true });
  }

  const attemptMatch = url.pathname.match(
    /^\/api\/mistakes\/(\d+)\/attempts$/
  );
  if (attemptMatch && request.method === "POST") {
    const mistakeId = parseId(attemptMatch[1]);
    const mistake = repository.getMistake(mistakeId, {
      includeSolution: false
    });
    if (!mistake) throw new HttpError(404, "没有找到这道错题");
    const body = await readJson(request);
    const answers = parseAttemptAnswers(body.answers);
    const result = await tutoringAgent.submitAttempt({
      mistakeId,
      answer: optionalText(body.answer),
      answers,
      independent:
        typeof body.independent === "boolean" ? body.independent : null,
      hintLevel: Number.isInteger(body.hintLevel) ? body.hintLevel : 0
    });
    const reviewSessionId = request.headers["x-review-session"];
    if (reviewSessionId) {
      markReviewSessionAnswered(
        reviewSessionId,
        mistakeId
      );
    }
    return sendJson(response, 200, result);
  }

  const reviewMatch = url.pathname.match(/^\/api\/review\/(\d+)$/);
  if (reviewMatch && request.method === "GET") {
    const mistake = repository.getMistake(parseId(reviewMatch[1]), {
      includeSolution: false
    });
    if (!mistake) throw new HttpError(404, "没有找到这道错题");
    return sendJson(response, 200, {
      ...mistake,
      reviewSessionId: issueReviewSession(mistake.id)
    });
  }

  const hintMatch = url.pathname.match(/^\/api\/review\/(\d+)\/hints$/);
  if (hintMatch && request.method === "POST") {
    const mistake = repository.getMistake(parseId(hintMatch[1]));
    if (!mistake) throw new HttpError(404, "没有找到这道错题");
    if (mistake.subject !== "math") {
      throw new HttpError(400, "当前学科暂不支持数学提示", {
        code: "QUESTION_SUBJECT_MATH_ONLY"
      });
    }
    const body = await readJson(request);
    const level = Number(body.level);
    if (!Number.isInteger(level) || level < 1 || level > 4) {
      throw new HttpError(400, "提示等级必须为 1～4");
    }
    const idempotencyKey = request.headers["idempotency-key"];
    if (!idempotencyKey) {
      throw new HttpError(400, "提示请求缺少幂等键");
    }
    return sendJson(
      response,
      200,
      await tutoringAgent.getHint({
        mistakeId: parseId(hintMatch[1]),
        level,
        partId:
          body.partId === undefined ? null : parseId(body.partId),
        idempotencyKey
      })
    );
  }

  const followUpMatch = url.pathname.match(
    /^\/api\/review\/(\d+)\/follow-up$/
  );
  if (followUpMatch && request.method === "POST") {
    const mistake = repository.getMistake(parseId(followUpMatch[1]));
    if (!mistake) throw new HttpError(404, "没有找到这道错题");
    if (mistake.subject !== "math") {
      throw new HttpError(400, "当前学科暂不支持数学追问", {
        code: "QUESTION_SUBJECT_MATH_ONLY"
      });
    }
    const body = await readJson(request);
    const question = requireText(body.question, "追问", 2000);
    const idempotencyKey = request.headers["idempotency-key"];
    if (!idempotencyKey) {
      throw new HttpError(400, "追问请求缺少幂等键");
    }
    return sendJson(
      response,
      200,
      await tutoringAgent.followUp({
        mistakeId: parseId(followUpMatch[1]),
        question,
        level: Number.isInteger(body.hintLevel) ? body.hintLevel : 1,
        partId:
          body.partId === undefined ? null : parseId(body.partId),
        idempotencyKey
      })
    );
  }

  throw new HttpError(404, "接口不存在", { code: "ROUTE_NOT_FOUND" });
}

function parseByteRange(value, size) {
  const header = String(value || "").trim();
  if (!header) return null;
  const match = /^bytes=(\d*)-(\d*)$/i.exec(header);
  if (!match || (!match[1] && !match[2])) return { invalid: true };
  let start;
  let end;
  if (!match[1]) {
    const suffix = Number(match[2]);
    if (!Number.isInteger(suffix) || suffix <= 0) return { invalid: true };
    start = Math.max(0, size - suffix);
    end = size - 1;
  } else {
    start = Number(match[1]);
    end = match[2] ? Number(match[2]) : size - 1;
  }
  if (
    !Number.isInteger(start) ||
    !Number.isInteger(end) ||
    start < 0 ||
    start >= size ||
    end < start
  ) {
    return { invalid: true };
  }
  return { start, end: Math.min(end, size - 1) };
}

async function serveAudioAsset(request, response, asset) {
  const range = parseByteRange(request.headers.range, asset.size);
  const commonHeaders = {
    "Content-Type": asset.contentType,
    "Accept-Ranges": "bytes",
    "Cache-Control":
      asset.cacheControl || "public, max-age=31536000, immutable",
    "X-Content-Type-Options": "nosniff"
  };
  if (range?.invalid) {
    response.writeHead(416, {
      "Content-Type": "application/json; charset=utf-8",
      "Content-Range": `bytes */${asset.size}`,
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff"
    });
    response.end(
      JSON.stringify({
        error: "音频 Range 超出文件范围",
        code: "AUDIO_RANGE_NOT_SATISFIABLE"
      })
    );
    return;
  }
  const start = range?.start ?? 0;
  const end = range?.end ?? asset.size - 1;
  const length = end - start + 1;
  response.writeHead(range ? 206 : 200, {
    ...commonHeaders,
    "Content-Length": length,
    ...(range
      ? { "Content-Range": `bytes ${start}-${end}/${asset.size}` }
      : {})
  });
  await new Promise((resolve, reject) => {
    const stream = createReadStream(asset.path, { start, end });
    stream.once("error", reject);
    response.once("finish", resolve);
    stream.pipe(response);
  });
}

async function serveVocabAudioStatic(request, response, pathname) {
  const requested = pathname.slice("/vocab-audio".length) || "/";
  const resolved = path.resolve(vocabAudioDirectory, `.${requested}`);
  if (!resolved.startsWith(`${vocabAudioDirectory}${path.sep}`)) {
    throw new HttpError(403, "禁止访问");
  }
  const extension = path.extname(resolved).toLowerCase();
  if (requested === "/manifest.json") {
    try {
      const content = await fs.readFile(resolved);
      response.writeHead(200, {
        "Content-Type": "application/json; charset=utf-8",
        "Content-Length": content.length,
        "Cache-Control": "no-cache",
        "X-Content-Type-Options": "nosniff"
      });
      response.end(content);
      return;
    } catch (error) {
      if (error.code === "ENOENT") {
        throw new HttpError(404, "音频清单不存在");
      }
      throw error;
    }
  }
  if (extension !== ".mp3" && extension !== ".ogg") {
    throw new HttpError(404, "页面不存在");
  }
  try {
    const stats = await fs.stat(resolved);
    if (!stats.isFile()) throw new HttpError(404, "页面不存在");
    return serveAudioAsset(request, response, {
      path: resolved,
      size: stats.size,
      contentType: MIME_TYPES[extension]
    });
  } catch (error) {
    if (error.code === "ENOENT") {
      throw new HttpError(404, "页面不存在");
    }
    throw error;
  }
}

async function serveStatic(request, response, pathname, extraHeaders = {}) {
  const requested = pathname === "/" ? "/index.html" : pathname;
  const resolved = path.resolve(publicDir, `.${requested}`);
  if (!resolved.startsWith(`${publicDir}${path.sep}`)) {
    throw new HttpError(403, "禁止访问");
  }

  try {
    const extension = path.extname(resolved).toLowerCase();
    let content = await fs.readFile(resolved);
    if (requested === "/index.html") {
      const build = await getBuildInfo();
      content = Buffer.from(
        content
          .toString("utf8")
          .replaceAll("__APP_VERSION__", build?.appJs || "dev")
          .replaceAll("__STYLES_VERSION__", build?.stylesCss || "dev")
          .replaceAll("__RELEASE_VERSION__", build?.versionLabel || "dev")
          .replaceAll("__BUILD_ID__", build?.appJs || "dev"),
        "utf8"
      );
    }
    response.writeHead(200, {
      "Content-Type":
        MIME_TYPES[extension] || "application/octet-stream",
      "Cache-Control": "no-cache",
      ...extraHeaders
    });
    response.end(content);
  } catch (error) {
    if (error.code === "ENOENT") {
      throw new HttpError(404, "页面不存在");
    }
    throw error;
  }
}

const server = http.createServer(async (request, response) => {
  const url = new URL(request.url || "/", `http://${request.headers.host}`);
  try {
    if (
      (url.pathname.startsWith("/api/companion/") ||
        url.pathname.startsWith("/internal/v1/companion/")) &&
      !featureFlagService.isEnabled("companion")
    ) {
      throw new HttpError(403, "伙伴能力已由平台关闭", {
        code: "FEATURE_DISABLED"
      });
    }
    if (
      url.pathname.startsWith("/api/eink/") &&
      !featureFlagService.isEnabled("legacy_eink_compat")
    ) {
      throw new HttpError(403, "旧墨水屏兼容接口已由平台关闭", {
        code: "FEATURE_DISABLED"
      });
    }
    if (
      url.pathname.startsWith("/internal/v1/learning/")
    ) {
      await learningHttpHandlers.handleInternal(request, response, url);
    } else if (url.pathname.startsWith("/internal/v1/companion/")) {
      await companionHttpHandlers.handleInternal(request, response, url);
    } else if (
      url.pathname.startsWith("/api/") ||
      API_DOC_REDIRECTS.has(url.pathname)
    ) {
      await handleApi(request, response, url);
    } else if (request.method === "GET") {
      const pathname = decodeURIComponent(url.pathname);
      if (pathname.startsWith("/vocab-audio/")) {
        await serveVocabAudioStatic(request, response, pathname);
      } else {
        await serveStatic(request, response, pathname);
      }
    } else {
      throw new HttpError(405, "不支持该请求");
    }
  } catch (error) {
    const publicError =
      error instanceof HttpError || Number.isInteger(error.status);
    const status =
      error instanceof HttpError
        ? error.status
        : Number.isInteger(error.status)
          ? error.status
          : 500;
    if (status === 500) {
      console.error(error.stack || error.message || String(error));
    }
    if (!response.headersSent) {
      const privateParentLearningPath =
        /^\/api\/parent\/(?:children\/[^/]+\/daily-learning|learning-records)(?:\/|$)/.test(
          url.pathname
        );
      const privateLearningRecordPath =
        /^\/api\/learning\/v2\/record-sessions(?:\/|$)/.test(url.pathname);
      const privateLegacyReportPath =
        /^\/api\/learning\/v2\/reports\/history(?:\/|$)/.test(url.pathname);
      sendJson(
        response,
        status,
        {
          error: publicError ? error.message : "服务器暂时出错",
          ...(publicError && error.code ? { code: error.code } : {})
        },
        {
          cacheControl:
            privateParentLearningPath ||
            privateLearningRecordPath ||
            privateLegacyReportPath
            ? "private, no-store"
            : "no-store"
        }
      );
    }
  }
});

scheduleAttachmentCleanup(
  { repository, attachmentStore },
  {
    onError: () => {
      console.warn("未引用题目图片清理失败，将在下次执行时重试。");
    }
  }
);

server.listen(port, host, () => {
  console.log(`数学错题教练已启动：http://${host}:${port}`);
  console.log(`数据文件：${databasePath}`);
  console.log(
    questionScanner.isConfigured()
      ? `OCR 扫描：${questionScanner.model}`
      : "OCR 扫描：未配置"
  );
  questionScanWorker.start();
});

function shutdown() {
  const scanWorkerStopped = questionScanWorker.stop();
  server.close(async () => {
    await scanWorkerStopped;
    repository.close();
    process.exit(0);
  });
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
