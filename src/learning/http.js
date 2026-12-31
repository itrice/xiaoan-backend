import { timingSafeEqual } from "node:crypto";

const MAX_JSON_BYTES = 64 * 1024;
const SESSION_PATH = /^\/api\/learning\/v2\/sessions\/([A-Za-z0-9_-]+)$/;
const SESSION_EVENTS_PATH =
  /^\/api\/learning\/v2\/sessions\/([A-Za-z0-9_-]+)\/events$/;
const TASK_ASSET_PATH =
  /^\/api\/learning\/v2\/sessions\/([A-Za-z0-9_-]+)\/tasks\/([A-Za-z0-9_-]+)\/assets\/([A-Za-z0-9_.:-]+)$/;
const AUDIO_PATH = /^\/api\/learning\/v2\/audio\/([A-Za-z0-9_-]+)$/;
const DAILY_LEARNING_PATH =
  /^\/api\/parent\/children\/([A-Za-z0-9_-]+)\/daily-learning$/;
const DAILY_RECORD_PATH =
  /^\/api\/parent\/children\/([A-Za-z0-9_-]+)\/daily-learning\/records\/([A-Za-z0-9_.:-]+)$/;
const DAILY_ASSET_PATH =
  /^\/api\/parent\/children\/([A-Za-z0-9_-]+)\/daily-learning\/assets\/([A-Za-z0-9_.:-]+)$/;
const RECORD_SESSIONS_PATH =
  /^\/api\/learning\/v2\/record-sessions$/;
const RECORD_SESSION_PATH =
  /^\/api\/learning\/v2\/record-sessions\/([A-Za-z0-9_.:-]{4,160})$/;
const RECORD_VERIFICATION_PATH =
  /^\/api\/learning\/v2\/record-sessions\/([A-Za-z0-9_.:-]{4,160})\/verification$/;
const PARENT_RECORDS_PATH = /^\/api\/parent\/learning-records$/;
const PARENT_RECORD_PATH =
  /^\/api\/parent\/learning-records\/([A-Za-z0-9_.:-]{4,160})$/;
const LEGACY_REPORT_HISTORY_PATH =
  /^\/api\/learning\/v2\/reports\/history$/;
const LEGACY_REPORT_DETAIL_PATH =
  /^\/api\/learning\/v2\/reports\/history\/([^/]+)\/([^/]+)$/;

const INTERNAL_SESSION_PATH =
  /^\/internal\/v1\/learning\/sessions\/([A-Za-z0-9_-]+)$/;
const INTERNAL_EVENTS_PATH =
  /^\/internal\/v1\/learning\/sessions\/([A-Za-z0-9_-]+)\/events$/;
const INTERNAL_AUDIO_PATH =
  /^\/internal\/v1\/learning\/audio\/([A-Za-z0-9_-]+)$/;
const INTERNAL_PAGE_PATH =
  /^\/internal\/v1\/learning\/pages\/([A-Za-z0-9_-]+)$/;

const INTERNAL_EVENT_KINDS = Object.freeze({
  pause_session: "pause",
  resume_session: "resume",
  end_session: "end_session",
  complete_session: "complete_session",
  request_hint: "request_hint",
  reveal_answer: "reveal_answer",
  submit_result: "submit_answer",
  submit_answer: "submit_answer",
  submit_manual_check: "submit_answer",
  request_audio_replay: "request_audio_replay",
  next_item: "next_item",
  previous_item: "previous_item"
});

class LearningHttpError extends Error {
  constructor(status, code, message) {
    super(message);
    this.name = "LearningHttpError";
    this.status = status;
    this.code = code;
  }
}

function sendJson(response, status, payload) {
  const body = Buffer.from(JSON.stringify(payload));
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": body.length,
    "Cache-Control": "private, no-store",
    "X-Content-Type-Options": "nosniff"
  });
  response.end(body);
}

async function readJson(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > MAX_JSON_BYTES) {
      throw new LearningHttpError(
        413,
        "LEARNING_BODY_TOO_LARGE",
        "学习接口请求体过大"
      );
    }
    chunks.push(chunk);
  }
  if (!chunks.length) return {};
  try {
    const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("not an object");
    }
    return parsed;
  } catch {
    throw new LearningHttpError(
      400,
      "INVALID_JSON",
      "请求体必须是有效的 JSON 对象"
    );
  }
}

function constantTimeEquals(leftValue, rightValue) {
  const left = Buffer.from(String(leftValue || ""));
  const right = Buffer.from(String(rightValue || ""));
  return (
    left.length === right.length &&
    left.length > 0 &&
    timingSafeEqual(left, right)
  );
}

function parsePositiveHeader(value, label) {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new LearningHttpError(
      400,
      "AGENT_SCOPE_REQUIRED",
      `内部学习请求缺少有效的 ${label}`
    );
  }
  return parsed;
}

function parseAudioFormat(value, fallback) {
  const format = String(value || fallback).trim().toLowerCase();
  if (format !== "mp3" && format !== "ogg") {
    throw new LearningHttpError(
      400,
      "LEARNING_AUDIO_FORMAT_INVALID",
      "音频格式只能是 mp3 或 ogg"
    );
  }
  return format;
}

function safeDecode(value) {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function headerValue(headers, names) {
  for (const name of names) {
    const value = headers[name];
    if (value !== undefined && value !== null && String(value).trim()) {
      return String(value).trim();
    }
  }
  return "";
}

function bearerCredential(headers) {
  const authorization = headerValue(headers, ["authorization"]);
  if (!authorization) return "";
  const [scheme, ...rest] = authorization.split(/\s+/);
  return scheme?.toLowerCase() === "bearer" ? rest.join("") : "";
}

function protocolActions(domainView) {
  const actions = [];
  const add = (value) => {
    if (value && !actions.includes(value)) actions.push(value);
  };
  for (const action of domainView.allowedActions || []) {
    const mapped = {
      pause: "pause_session",
      resume: "resume_session",
      end_session: "end_session",
      request_hint: "request_hint",
      reveal_answer: "reveal_answer",
      submit_answer: "submit_result"
    }[action];
    add(mapped || action);
  }
  if (domainView.session?.status === "active") {
    add("complete_session");
    if (domainView.session.kind === "dictation") {
      add("request_audio_replay");
    }
  }
  return actions;
}

function protocolSpeech(domainView) {
  const status = domainView.session?.status;
  if (status === "paused") return "已经暂停。想继续时可以说“继续学习”。";
  if (status === "completed") return "这次学习已经完成，屏幕会保留本次结果和复习安排。";
  if (status === "expired") return "这次学习已经过期，请重新开始。";
  if (status === "abandoned") return "这次学习已经结束。";
  const presentation = domainView.task?.presentation || {};
  if (presentation.hint) return `提示：${presentation.hint}`;
  if (domainView.session?.kind === "dictation") {
    return "先听一遍，再把听到的单词或词语写下来。";
  }
  return "请看屏幕上的题目，先自己试一步；需要时再请求提示。";
}

function toProtocolSession(domainView, context = null, pageService = null) {
  const taskPresentation = domainView.task?.presentation || {};
  const presentation = {};
  if (taskPresentation.audioId) {
    presentation.audio_id = taskPresentation.audioId;
    presentation.rate = taskPresentation.rate || "normal";
  }
  if (taskPresentation.question) presentation.question = taskPresentation.question;
  if (taskPresentation.hint) presentation.hint = taskPresentation.hint;
  if (taskPresentation.answer !== undefined) {
    presentation.answer = taskPresentation.answer;
  }
  if (context && pageService) {
    const pageId =
      domainView.session?.kind === "dictation" &&
      domainView.session?.status === "completed"
        ? pageService.issueResultForSession(context, domainView)
        : pageService.issueForSession(context, domainView);
    if (pageId) presentation.page_id = pageId;
  }
  const status = domainView.session?.status || "expired";
  return {
    session_id: domainView.session?.id,
    kind: domainView.session?.kind || "unknown",
    subject: domainView.session?.subject || null,
    state:
      status === "active"
        ? "awaiting_response"
        : status,
    is_last_task: domainView.isLastTask === true,
    allowed_actions: protocolActions(domainView),
    presentation,
    speech: protocolSpeech(domainView),
    ...(domainView.dictationPlan
      ? {
          dictation_plan: {
            date: domainView.dictationPlan.date,
            textbook_id: domainView.dictationPlan.textbookId,
            textbook_name: domainView.dictationPlan.textbookName,
            limits: domainView.dictationPlan.limits,
            available: domainView.dictationPlan.available,
            planned: domainView.dictationPlan.planned,
            deferred: domainView.dictationPlan.deferred,
            timing: domainView.dictationPlan.timing
          }
        }
      : {})
  };
}

function toProtocolEventResult(
  domainResult,
  duplicate,
  context = null,
  pageService = null
) {
  return {
    accepted: true,
    duplicate: duplicate === true,
    session: toProtocolSession(domainResult, context, pageService)
  };
}

export function createLearningHttpHandlers({
  service,
  dailyDetailService = null,
  legacyReportService = null,
  pageService = null,
  vocabAudioCatalog,
  vocabAudioGeneration = null,
  serveAudioAsset,
  agentServiceToken = ""
}) {
  if (!service || !vocabAudioCatalog || typeof serveAudioAsset !== "function") {
    throw new TypeError("学习 HTTP 处理器缺少必要依赖");
  }

  async function serveAuthorizedAudio({
    request,
    response,
    url,
    context,
    audioId,
    studentId,
    defaultFormat
  }) {
    const grant = service.authorizeAudio(context, audioId, studentId);
    const format = parseAudioFormat(
      url.searchParams.get("format"),
      defaultFormat
    );
    const asset =
      vocabAudioGeneration && context?.familyId
        ? await vocabAudioGeneration.resolveAudio({
            familyId: context.familyId,
            subject: grant.subject,
            term: grant.term,
            format
          })
        : await vocabAudioCatalog.resolve(
            grant.subject,
            grant.term,
            format
          );
    if (!asset) {
      throw new LearningHttpError(
        404,
        "LEARNING_AUDIO_NOT_FOUND",
        "该听写音频暂不可用，请切换手动听写"
      );
    }
    await serveAudioAsset(request, response, asset);
  }

  async function handleBrowser(request, response, url) {
    const pathname = url.pathname;
    if (
      /^\/api\/parent\/children\/[^/]+\/daily-learning(?:\/|$)/.test(pathname)
    ) {
      if (!dailyDetailService) {
        throw new LearningHttpError(
          503,
          "LEARNING_DAILY_DETAIL_UNAVAILABLE",
          "每日学习明细暂不可用"
        );
      }
      if (request.method !== "GET") {
        throw new LearningHttpError(
          405,
          "LEARNING_DAILY_METHOD_NOT_ALLOWED",
          "每日学习明细只支持只读查询"
        );
      }
      const invoke = (callback) => {
        try {
          return callback();
        } catch (error) {
          if (Number.isInteger(error?.status) && error?.code) throw error;
          throw new LearningHttpError(
            503,
            "LEARNING_DAILY_DETAIL_UNAVAILABLE",
            "每日学习明细暂不可用"
          );
        }
      };

      const dailyMatch = DAILY_LEARNING_PATH.exec(pathname);
      if (dailyMatch) {
        const result = invoke(() =>
          dailyDetailService.list(request.tenantContext, {
            childId: safeDecode(dailyMatch[1]),
            date: url.searchParams.get("date"),
            subject: url.searchParams.get("subject"),
            cursor: url.searchParams.get("cursor"),
            limit: url.searchParams.get("limit")
          })
        );
        sendJson(response, 200, result);
        return true;
      }

      const recordMatch = DAILY_RECORD_PATH.exec(pathname);
      if (recordMatch) {
        const result = invoke(() =>
          dailyDetailService.getRecord(request.tenantContext, {
            childId: safeDecode(recordMatch[1]),
            recordId: safeDecode(recordMatch[2])
          })
        );
        sendJson(response, 200, result);
        return true;
      }

      const assetMatch = DAILY_ASSET_PATH.exec(pathname);
      if (assetMatch) {
        const asset = invoke(() =>
          dailyDetailService.getAsset(request.tenantContext, {
            childId: safeDecode(assetMatch[1]),
            assetRef: safeDecode(assetMatch[2])
          })
        );
        response.writeHead(200, {
          "Content-Type": asset.mimeType,
          "Content-Length": asset.bytes.length,
          "Content-Disposition": "inline",
          "Cache-Control": "private, no-store, no-transform",
          "X-Content-Type-Options": "nosniff",
          "Cross-Origin-Resource-Policy": "same-origin"
        });
        response.end(asset.bytes);
        return true;
      }

      throw new LearningHttpError(
        404,
        "LEARNING_DAILY_ROUTE_NOT_FOUND",
        "每日学习明细接口不存在"
      );
    }
    if (/^\/api\/parent\/learning-records(?:\/|$)/.test(pathname)) {
      if (request.method !== "GET") {
        throw new LearningHttpError(
          405,
          "LEARNING_RECORD_METHOD_NOT_ALLOWED",
          "家长学习记录接口只支持只读查询"
        );
      }
      if (PARENT_RECORDS_PATH.test(pathname)) {
        sendJson(
          response,
          200,
          service.listParentLearningRecords(request.tenantContext, {
            childId: url.searchParams.get("childId"),
            status: url.searchParams.get("status")
          })
        );
        return true;
      }
      const recordMatch = PARENT_RECORD_PATH.exec(pathname);
      if (recordMatch) {
        sendJson(
          response,
          200,
          service.getParentLearningRecord(request.tenantContext, {
            sessionId: safeDecode(recordMatch[1]),
            childId: url.searchParams.get("childId")
          })
        );
        return true;
      }
      throw new LearningHttpError(
        404,
        "LEARNING_RECORD_ROUTE_NOT_FOUND",
        "家长学习记录接口不存在"
      );
    }
    if (!pathname.startsWith("/api/learning/v2/")) return false;

    if (
      /^\/api\/learning\/v2\/reports\/history(?:\/|$)/.test(pathname)
    ) {
      if (!legacyReportService) {
        throw new LearningHttpError(
          503,
          "LEGACY_REPORT_UNAVAILABLE",
          "历史报告暂不可用"
        );
      }
      if (request.method !== "GET") {
        throw new LearningHttpError(
          405,
          "LEGACY_REPORT_METHOD_NOT_ALLOWED",
          "历史报告只支持只读查询"
        );
      }
      if (LEGACY_REPORT_HISTORY_PATH.test(pathname)) {
        sendJson(
          response,
          200,
          legacyReportService.list(request.tenantContext)
        );
        return true;
      }
      const reportMatch = LEGACY_REPORT_DETAIL_PATH.exec(pathname);
      if (reportMatch) {
        sendJson(
          response,
          200,
          legacyReportService.get(
            request.tenantContext,
            safeDecode(reportMatch[1]),
            safeDecode(reportMatch[2])
          )
        );
        return true;
      }
      throw new LearningHttpError(
        404,
        "LEGACY_REPORT_ROUTE_NOT_FOUND",
        "历史报告接口不存在"
      );
    }

    if (RECORD_SESSIONS_PATH.test(pathname)) {
      if (request.method !== "GET") {
        throw new LearningHttpError(
          405,
          "LEARNING_RECORD_METHOD_NOT_ALLOWED",
          "学习记录列表只支持只读查询"
        );
      }
      sendJson(
        response,
        200,
        service.listRecordSessions(request.tenantContext, {
          status: url.searchParams.get("status")
        })
      );
      return true;
    }

    const verificationMatch = RECORD_VERIFICATION_PATH.exec(pathname);
    if (verificationMatch) {
      if (request.method !== "POST") {
        throw new LearningHttpError(
          405,
          "LEARNING_RECORD_METHOD_NOT_ALLOWED",
          "学习记录核对只支持 POST"
        );
      }
      const body = await readJson(request);
      sendJson(
        response,
        200,
        service.verifyRecordSession(
          request.tenantContext,
          safeDecode(verificationMatch[1]),
          body
        )
      );
      return true;
    }

    const recordSessionMatch = RECORD_SESSION_PATH.exec(pathname);
    if (recordSessionMatch) {
      if (request.method !== "GET") {
        throw new LearningHttpError(
          405,
          "LEARNING_RECORD_METHOD_NOT_ALLOWED",
          "学习场次详情只支持只读查询"
        );
      }
      sendJson(
        response,
        200,
        service.getRecordSession(
          request.tenantContext,
          safeDecode(recordSessionMatch[1])
        )
      );
      return true;
    }

    if (
      request.method === "POST" &&
      pathname === "/api/learning/v2/sessions"
    ) {
      const body = await readJson(request);
      const result = service.createSession(request.tenantContext, body);
      sendJson(response, 201, result);
      return true;
    }

    if (
      request.method === "GET" &&
      pathname === "/api/learning/v2/progress"
    ) {
      sendJson(response, 200, service.getProgress(request.tenantContext));
      return true;
    }

    if (
      request.method === "GET" &&
      pathname === "/api/learning/v2/reports/weekly"
    ) {
      const to =
        url.searchParams.get("to") ||
        url.searchParams.get("end") ||
        new Date().toISOString();
      const from =
        url.searchParams.get("from") ||
        new Date(Date.parse(to) - 6 * 24 * 60 * 60 * 1000).toISOString();
      sendJson(
        response,
        200,
        service.buildWeeklyReport(request.tenantContext, { from, to })
      );
      return true;
    }

    const eventsMatch = SESSION_EVENTS_PATH.exec(pathname);
    if (eventsMatch && request.method === "POST") {
      const body = await readJson(request);
      const sessionId = safeDecode(eventsMatch[1]);
      const submitManualCheck = body.kind === "submit_manual_check";
      const result = service.appendEvent(request.tenantContext, sessionId, {
        ...body,
        kind: submitManualCheck ? "submit_answer" : body.kind,
        payload: {
          ...(body.payload || {}),
          ...(submitManualCheck ? { answerMode: "manual_check" } : {}),
          source: "web"
        }
      });
      sendJson(response, 200, result);
      return true;
    }

    const sessionMatch = SESSION_PATH.exec(pathname);
    if (sessionMatch && request.method === "GET") {
      const sessionId = safeDecode(sessionMatch[1]);
      sendJson(
        response,
        200,
        service.getSession(request.tenantContext, sessionId)
      );
      return true;
    }

    const taskAssetMatch = TASK_ASSET_PATH.exec(pathname);
    if (taskAssetMatch && request.method === "GET") {
      const asset = service.getTaskAsset(
        request.tenantContext,
        safeDecode(taskAssetMatch[1]),
        safeDecode(taskAssetMatch[2]),
        safeDecode(taskAssetMatch[3])
      );
      response.writeHead(200, {
        "Content-Type": asset.mimeType,
        "Content-Length": asset.bytes.length,
        "Content-Disposition": "inline",
        "Cache-Control": "private, no-store, no-transform",
        "X-Content-Type-Options": "nosniff",
        "Cross-Origin-Resource-Policy": "same-origin"
      });
      response.end(asset.bytes);
      return true;
    }

    const audioMatch = AUDIO_PATH.exec(pathname);
    if (audioMatch && request.method === "GET") {
      await serveAuthorizedAudio({
        request,
        response,
        url,
        context: request.tenantContext,
        audioId: safeDecode(audioMatch[1]),
        defaultFormat: "mp3"
      });
      return true;
    }

    throw new LearningHttpError(
      404,
      "LEARNING_ROUTE_NOT_FOUND",
      "学习接口不存在或请求方法不支持"
    );
  }

  function authorizeAgent(request) {
    if (!String(agentServiceToken || "").trim()) {
      throw new LearningHttpError(
        503,
        "AGENT_SERVICE_AUTH_UNCONFIGURED",
        "内部学习接口尚未配置服务凭据"
      );
    }
    const provided =
      bearerCredential(request.headers) ||
      headerValue(request.headers, ["x-agent-service-token"]);
    if (!constantTimeEquals(provided, agentServiceToken)) {
      throw new LearningHttpError(
        401,
        "AGENT_SERVICE_UNAUTHORIZED",
        "Agent 服务凭据无效"
      );
    }
    const familyValue = headerValue(request.headers, [
      "x-xiaoan-family-id",
      "x-family-id"
    ]);
    const studentValue = headerValue(request.headers, [
      "x-xiaoan-child-id",
      "x-student-id"
    ]);
    const devicePublicId = headerValue(request.headers, [
      "x-xiaoan-device-id",
      "x-device-id"
    ]);
    const familyId = parsePositiveHeader(
      familyValue,
      "X-Xiaoan-Family-Id"
    );
    const studentId = parsePositiveHeader(
      studentValue,
      "X-Xiaoan-Child-Id"
    );
    return service.resolveInternalContext({
      familyId,
      studentId,
      devicePublicId
    });
  }

  async function handleInternal(request, response, url) {
    const pathname = url.pathname;
    if (!pathname.startsWith("/internal/v1/learning/")) return false;
    const context = authorizeAgent(request);

    if (
      request.method === "POST" &&
      pathname === "/internal/v1/learning/sessions"
    ) {
      const body = await readJson(request);
      const result = service.createSession(context, {
        kind: body.kind,
        subject: body.subject,
        timeBudgetSeconds: body.timeBudgetSeconds,
        requestId: body.request_id ?? body.requestId,
        studentId: body.studentId
      });
      sendJson(
        response,
        201,
        toProtocolSession(result, context, pageService)
      );
      return true;
    }

    const eventsMatch = INTERNAL_EVENTS_PATH.exec(pathname);
    if (eventsMatch && request.method === "POST") {
      const body = await readJson(request);
      const sessionId = safeDecode(eventsMatch[1]);
      const headerEventId = headerValue(request.headers, ["idempotency-key"]);
      const bodyEventId = String(body.event_id ?? body.eventId ?? "").trim();
      if (headerEventId && bodyEventId && headerEventId !== bodyEventId) {
        throw new LearningHttpError(
          400,
          "LEARNING_EVENT_ID_MISMATCH",
          "Idempotency-Key 与事件 event_id 不一致"
        );
      }
      const eventId = headerEventId || bodyEventId;
      const protocolName = String(body.name ?? body.kind ?? "").trim();
      const domainKind = INTERNAL_EVENT_KINDS[protocolName];
      if (!domainKind) {
        throw new LearningHttpError(
          400,
          "LEARNING_EVENT_KIND_INVALID",
          "不支持的学习事件名称"
        );
      }
      const previous = service.getEventReceipt(context, sessionId, eventId);
      if (previous) {
        sendJson(
          response,
          200,
          toProtocolEventResult(
            previous.result,
            true,
            context,
            pageService
          )
        );
        return true;
      }
      const rawPayload =
        body.payload && typeof body.payload === "object"
          ? body.payload
          : {};
      const normalizedPayload =
        protocolName === "submit_manual_check"
          ? { ...rawPayload, answerMode: "manual_check" }
          : rawPayload;
      const payloadSource =
        String(normalizedPayload.source || "agent").trim() === "voice"
          ? "agent"
          : String(normalizedPayload.source || "agent").trim();
      const result = service.appendEvent(context, sessionId, {
        eventId,
        kind: domainKind,
        payload: {
          ...normalizedPayload,
          source: payloadSource
        }
      });
      sendJson(
        response,
        200,
        toProtocolEventResult(result, false, context, pageService)
      );
      return true;
    }

    const sessionMatch = INTERNAL_SESSION_PATH.exec(pathname);
    if (sessionMatch && request.method === "GET") {
      const sessionId = safeDecode(sessionMatch[1]);
      sendJson(
        response,
        200,
        toProtocolSession(
          service.getSession(context, sessionId),
          context,
          pageService
        )
      );
      return true;
    }

    const pageMatch = INTERNAL_PAGE_PATH.exec(pathname);
    if (pageMatch && request.method === "GET") {
      if (!pageService) {
        throw new LearningHttpError(
          503,
          "LEARNING_PAGE_SERVICE_UNAVAILABLE",
          "学习页面服务尚未配置"
        );
      }
      const page = await pageService.getPage(
        context,
        safeDecode(pageMatch[1]),
        {
          ifNoneMatch: headerValue(request.headers, ["if-none-match"]),
          textScale: url.searchParams.get("text_scale")
        }
      );
      const headers = {
        ETag: page.etag,
        "X-Etag": page.etag,
        "X-Layout-Version": page.layoutVersion,
        "X-Page-Type": page.pageType,
        "X-Page-Expires-At": page.expiresAt,
        "X-Cache-Epoch": String(page.cacheEpoch),
        "Cache-Control": "private, no-cache, no-transform",
        "X-Content-Type-Options": "nosniff"
      };
      if (page.notModified) {
        response.writeHead(304, headers);
        response.end();
        return true;
      }
      response.writeHead(200, {
        ...headers,
        "Content-Type": "application/octet-stream",
        "Content-Length": page.frame.length
      });
      response.end(page.frame);
      return true;
    }

    const audioMatch = INTERNAL_AUDIO_PATH.exec(pathname);
    if (audioMatch && request.method === "GET") {
      const rate = String(url.searchParams.get("rate") || "normal").trim();
      if (rate !== "normal" && rate !== "slow") {
        throw new LearningHttpError(
          400,
          "LEARNING_AUDIO_RATE_INVALID",
          "音频速度只能是 normal 或 slow"
        );
      }
      if (rate === "slow") {
        throw new LearningHttpError(
          422,
          "LEARNING_AUDIO_RATE_UNSUPPORTED",
          "慢速音频尚未生成，请先使用正常播放"
        );
      }
      await serveAuthorizedAudio({
        request,
        response,
        url,
        context,
        audioId: safeDecode(audioMatch[1]),
        defaultFormat: "ogg"
      });
      return true;
    }

    throw new LearningHttpError(
      404,
      "LEARNING_ROUTE_NOT_FOUND",
      "内部学习接口不存在或请求方法不支持"
    );
  }

  return { handleBrowser, handleInternal };
}
